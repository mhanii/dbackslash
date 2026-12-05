// @ts-check

/**
 * Deterministic facts about a compiled PDF (pdf_facts tool, requirement
 * checks). Input: the layout from CLSI pdf-text (positioned text spans with
 * fonts, image boxes) and the parsed compile log. No LLM and no rendering:
 * every fact is computed from positions, font sizes and log entries, so the
 * same PDF always gives the same answer.
 *
 * @typedef {{top: number, left: number, width: number, height: number, font: string, text: string}} Span
 * @typedef {{top: number, left: number, width: number, height: number}} Box
 * @typedef {{number: number, height: number, width: number, spans: Span[], images?: Box[]}} Page
 * @typedef {{fonts: Record<string, {family: string, size: number}>, pages: Page[], fontNames: string[]}} PdfText
 * @typedef {{success?: boolean, errors?: Array<{message: string, line?: any, file?: string}>, warnings?: Array<{message: string}>, typesetting?: Array<{message: string, line?: any, file?: string}>, pageCount?: number|null}} CompileLog
 *
 * @typedef {Object} Issue
 * @property {'overflow'|'image_overflow'|'stranded_heading'|'lines_before_heading'|'float_after_reference'|'overfull_box'|'missing_file'|'undefined_reference'|'empty_page'} type
 * @property {number|null} page
 * @property {string} detail
 */

/** pdftohtml keeps the 6-letter subset tag of embedded fonts (ABCDEF+CMR10). */
const family = f => (f?.family ?? '').replace(/^[A-Z]{6}\+/, '')

const CAPTION_RE = /^(Figure|Fig\.|Table|Figura|Tabla|Cuadro)\s*~?(\d+(?:\.\d+)?)\s*[:.]/i
const REF_RE = /\b(Figure|Fig\.|Table|Figura|Tabla|Cuadro)\s*~?(\d+(?:\.\d+)?)\b/gi

/** @param {string} kind */
const floatKind = kind => (/^(tab|cuadro)/i.test(kind) ? 'table' : 'figure')

/**
 * Group a page's spans into text lines (same baseline within 3 units).
 *
 * @param {Span[]} spans
 */
function toLines(spans) {
  const sorted = [...spans].sort((a, b) => a.top - b.top || a.left - b.left)
  /** @type {Array<{top: number, bottom: number, left: number, right: number, size: number, text: string, spans: Span[]}>} */
  const lines = []
  for (const s of sorted) {
    const last = lines.at(-1)
    if (last && Math.abs(last.top - s.top) <= 3) {
      last.spans.push(s)
      last.text += ' ' + s.text
      last.left = Math.min(last.left, s.left)
      last.right = Math.max(last.right, s.left + s.width)
      last.bottom = Math.max(last.bottom, s.top + s.height)
    } else {
      lines.push({ top: s.top, bottom: s.top + s.height, left: s.left, right: s.left + s.width, size: 0, text: s.text, spans: [s] })
    }
  }
  return lines
}

/** @param {number[]} xs @param {number} q */
function quantile(xs, q) {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))]
}

/**
 * @param {PdfText} pdf
 * @param {CompileLog} [log]
 */
export function analyzePdf(pdf, log = {}) {
  const fontSize = id => pdf.fonts[id]?.size ?? 0

  // Body font size: the size carrying the most characters.
  /** @type {Record<number, number>} */
  const charsBySize = {}
  for (const p of pdf.pages) {
    for (const s of p.spans) {
      const z = fontSize(s.font)
      charsBySize[z] = (charsBySize[z] ?? 0) + s.text.length
    }
  }
  const bodySize = Number(
    Object.entries(charsBySize).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
  )

  // Text area from body-size lines across the document (robust quantiles),
  // so a single line in the margin stands out against it.
  const lefts = []
  const rights = []
  for (const p of pdf.pages) {
    for (const s of p.spans) {
      if (fontSize(s.font) !== bodySize) continue
      lefts.push(s.left)
      rights.push(s.left + s.width)
    }
  }
  const textLeft = quantile(lefts, 0.05)
  const textRight = quantile(rights, 0.95)

  /** @type {Issue[]} */
  const issues = []
  const pages = []
  /** @type {Record<string, {kind: string, number: string, captionPage: number|null, firstRefPage: number|null}>} */
  const floats = {}

  for (const p of pdf.pages) {
    const lines = toLines(p.spans)
    for (const l of lines) l.size = Math.max(...l.spans.map(s => fontSize(s.font)))
    const isHeading = l =>
      l.size >= bodySize * 1.15 && l.text.trim().length > 0 && l.text.length <= 120
    const headings = lines.filter(isHeading)

    // Text running past the text area / page edge.
    for (const l of lines) {
      if (l.right > p.width - 2 || l.right > textRight + 15) {
        issues.push({
          type: 'overflow',
          page: p.number,
          detail: `line "${l.text.slice(0, 50)}" ends ${Math.round(l.right - textRight)} units right of the text area`,
        })
      }
    }
    for (const img of p.images ?? []) {
      if (img.left < 0 || img.top < 0 || img.left + img.width > p.width || img.top + img.height > p.height) {
        issues.push({ type: 'image_overflow', page: p.number, detail: `image at (${img.left},${img.top}) ${img.width}×${img.height} extends beyond the page` })
      } else if (img.left + img.width > textRight + 15) {
        issues.push({ type: 'image_overflow', page: p.number, detail: `image ${img.width} wide extends ${Math.round(img.left + img.width - textRight)} units past the right edge of the text area` })
      }
    }

    // Headings stranded at the bottom, and lines of a paragraph carried over
    // to the top of a page right before a heading.
    for (const h of headings) {
      const after = lines.filter(l => l.top > h.top && !isHeading(l))
      if (h.top / p.height > 0.8 && after.length < 2) {
        issues.push({ type: 'stranded_heading', page: p.number, detail: `heading "${h.text.slice(0, 50)}" sits at the bottom of the page with ${after.length} line(s) after it` })
      }
    }
    const firstHeadingIdx = lines.findIndex(isHeading)
    if (p.number > 1 && firstHeadingIdx > 0 && firstHeadingIdx <= 2) {
      issues.push({ type: 'lines_before_heading', page: p.number, detail: `page starts with ${firstHeadingIdx} line(s) of the previous paragraph before heading "${lines[firstHeadingIdx].text.slice(0, 50)}"` })
    }

    // Float captions and references.
    for (const l of lines) {
      const cap = CAPTION_RE.exec(l.text.trim())
      if (cap) {
        const key = `${floatKind(cap[1])} ${cap[2]}`
        floats[key] ??= { kind: floatKind(cap[1]), number: cap[2], captionPage: null, firstRefPage: null }
        floats[key].captionPage ??= p.number
        continue
      }
      for (const m of l.text.matchAll(REF_RE)) {
        const key = `${floatKind(m[1])} ${m[2]}`
        floats[key] ??= { kind: floatKind(m[1]), number: m[2], captionPage: null, firstRefPage: null }
        floats[key].firstRefPage ??= p.number
      }
    }

    const nonEmpty = lines.filter(l => l.text.trim()).length
    if (nonEmpty === 0 && (p.images ?? []).length === 0) {
      issues.push({ type: 'empty_page', page: p.number, detail: 'page has no text and no images' })
    }
    pages.push({
      page: p.number,
      lines: nonEmpty,
      headings: headings.map(h => h.text.trim().slice(0, 80)),
      images: (p.images ?? []).length,
      fonts: [...new Set(p.spans.map(s => family(pdf.fonts[s.font])).filter(Boolean))],
      firstLine: lines[0]?.text.trim().slice(0, 80) ?? '',
      lastLine: lines.at(-1)?.text.trim().slice(0, 80) ?? '',
    })
  }

  for (const [key, f] of Object.entries(floats)) {
    if (f.captionPage != null && f.firstRefPage != null && f.captionPage > f.firstRefPage) {
      issues.push({ type: 'float_after_reference', page: f.captionPage, detail: `${key} is on page ${f.captionPage} but first referenced on page ${f.firstRefPage}` })
    }
  }

  for (const t of log.typesetting ?? []) {
    const m = /Overfull \\hbox \(([\d.]+)pt too wide\)/.exec(t.message ?? '')
    if (m && Number(m[1]) >= 1) {
      issues.push({ type: 'overfull_box', page: null, detail: `${t.message.split('\n')[0]}${t.line ? ` (${t.file ?? ''}:${t.line})` : ''}` })
    }
  }
  for (const e of [...(log.errors ?? []), ...(log.warnings ?? [])]) {
    const msg = e.message ?? ''
    if (/File [`'][^']+' not found|cannot find image|Missing file/i.test(msg)) {
      issues.push({ type: 'missing_file', page: null, detail: msg.split('\n')[0] })
    } else if (/(Reference|Citation) .* undefined/i.test(msg)) {
      issues.push({ type: 'undefined_reference', page: null, detail: msg.split('\n')[0] })
    }
  }

  return {
    pageCount: pdf.pages.length,
    bodyFontSize: bodySize,
    fonts: [...new Set(Object.values(pdf.fonts).map(family))],
    floats: Object.entries(floats).map(([key, f]) => ({ float: key, captionPage: f.captionPage, firstRefPage: f.firstRefPage })),
    pages,
    issues,
  }
}

/**
 * Restrict an analysis to one page (issues without a page are kept: the log
 * does not say where an overfull box landed).
 *
 * @param {ReturnType<typeof analyzePdf>} facts
 * @param {number} page
 */
export function factsForPage(facts, page) {
  return {
    pageCount: facts.pageCount,
    page: facts.pages.find(p => p.page === page) ?? null,
    floats: facts.floats.filter(f => f.captionPage === page || f.firstRefPage === page),
    issues: facts.issues.filter(i => i.page === page || i.page == null),
  }
}
