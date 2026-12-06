// @ts-check
import { decodeSynctex, pagesOfLines } from './synctex.js'
import { sourceStructure } from './source.js'

/**
 * Exact facts about a compiled PDF (pdf_facts tool, requirement checks).
 * Every fact comes from a source that states it, never from how the page
 * looks:
 *   - PDF geometry (CLSI pdf-text, pdftohtml): text, fonts, images, and
 *     whether anything lies outside the paper;
 *   - the compile log: what TeX itself reports (overfull boxes, missing
 *     files, undefined references);
 *   - SyncTeX (in pdf-text) + the source: which page each heading, float,
 *     reference and overfull box landed on, which typeset rows a page
 *     holds, and boxes TeX placed past the text block's edges without an
 *     overfull report (\makebox, \resizebox: "overflow"; content inside
 *     zero-width boxes, scaled or rotated, is not measured). A SyncTeX row is a line box TeX stacked in a vertical list; all
 *     rows of a paragraph link to the same source line.
 * A page-level issue is reported only when it provably holds: if a source
 * line spans pages and the answer depends on where in it a construct sits,
 * nothing is claimed. Without SyncTeX the page-level facts are omitted
 * (exactPages: false), not estimated.
 *
 * @typedef {{top: number, left: number, width: number, height: number, font: string, text: string}} Span
 * @typedef {{top: number, left: number, width: number, height: number}} Box
 * @typedef {{number: number, height: number, width: number, spans: Span[], images?: Box[]}} Page
 * @typedef {{fonts: Record<string, {family: string, size: number}>, pages: Page[], fontNames: string[], synctex?: string|null}} PdfText
 * @typedef {{success?: boolean, errors?: Array<{message: string, line?: any, file?: string}>, warnings?: Array<{message: string}>, typesetting?: Array<{message: string, line?: any, file?: string}>, pageCount?: number|null}} CompileLog
 *
 * @typedef {Object} Issue
 * @property {'overflow'|'image_overflow'|'stranded_heading'|'lines_before_heading'|'float_after_reference'|'overfull_box'|'missing_file'|'undefined_reference'|'empty_page'} type
 * @property {number|null} page
 * @property {string} detail
 */

/** pdftohtml keeps the 6-letter subset tag of embedded fonts (ABCDEF+CMR10). */
const family = f => (f?.family ?? '').replace(/^[A-Z]{6}\+/, '')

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

/**
 * An Overfull \hbox (too wide) or \vbox (too high) report: its size in pt.
 * @param {string|undefined} msg
 */
export const overfull = msg => Number(/Overfull \\[hv]box \(([\d.]+)pt too (?:wide|high)\)/.exec(msg ?? '')?.[1] ?? 0)

/** A reference or citation LaTeX names as missing; the page may be "iv" or "A-1". */
export const UNDEFINED_REF = /(Reference|Citation) [`'][^']*' (on page .*?)?undefined/i

/** Source lines an overfull report names: "at lines 10--12", "at line 45". */
export const reportLines = msg => {
  const m = /at lines? (\d+)(?:--(\d+))?/.exec(msg ?? '')
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null
}

/**
 * @param {PdfText} pdf
 * @param {CompileLog} [log]
 * @param {Record<string, string>} [files]  project text files, for the page-level facts
 */
export function analyzePdf(pdf, log = {}, files = {}) {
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
  const bodySize = Number(Object.entries(charsBySize).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0)

  /** @type {Issue[]} */
  const issues = []

  // ── PDF geometry ──
  for (const p of pdf.pages) {
    for (const s of p.spans) {
      if (s.left < 0 || s.left + s.width > p.width) {
        issues.push({ type: 'overflow', page: p.number, detail: `text "${s.text.slice(0, 50)}" spans x=${s.left}..${s.left + s.width}, outside the ${p.width}-wide page` })
      }
    }
    for (const img of p.images ?? []) {
      if (img.left < 0 || img.top < 0 || img.left + img.width > p.width || img.top + img.height > p.height) {
        issues.push({ type: 'image_overflow', page: p.number, detail: `image at (${img.left},${img.top}) ${img.width}×${img.height} extends beyond the ${p.width}×${p.height} page` })
      }
    }
  }

  // ── SyncTeX + source ──
  /** @type {import('./synctex.js').Protrusion[]} */
  const protrusions = []
  const sync = decodeSynctex(pdf.synctex, protrusions)
  // Boxes TeX placed past the text block's edges without an overfull
  // report (\makebox, \resizebox, ...): one issue per source line and page,
  // the widest. Only boxes of the document's own files.
  const widest = new Map()
  for (const p of protrusions) {
    if (!p.file) continue
    const k = `${p.page}:${p.file}:${p.line}`
    if (!widest.has(k) || widest.get(k).by < p.by) widest.set(k, p)
  }
  for (const p of widest.values()) {
    issues.push({ type: 'overflow', page: p.page, detail: `content from ${p.file}:${p.line} reaches ${(p.by / 65536).toFixed(1)}pt past the text block into the ${p.side} margin on page ${p.page}` })
  }
  const src = sourceStructure(files)
  const exactPages = !!sync && !!src.root
  /** @type {Record<number, string[]>} heading titles per page */
  const headingsOn = {}
  /** @type {Array<{float: string, page: number|null, firstRefPage: number|null}>} */
  const floats = []
  if (sync && src.root) {
    const pagesOf = (file, from, to) => pagesOfLines(sync, file, from, to)
    const bodyRows = page => sync.filter(r => r.page === page && r.row).sort((a, b) => a.v - b.v)
    const lastPage = pdf.pages.length

    for (const h of src.headings) {
      const pages = pagesOf(h.file, h.from, h.to)
      if (pages.length !== 1) continue // not typeset, or ambiguous
      const page = pages[0]
      ;(headingsOn[page] ??= []).push(h.title)
      const own = sync.filter(r => r.inBlock && r.page === page && r.file === h.file && r.line >= h.from && r.line <= h.to)
      const top = Math.min(...own.map(r => r.v))
      const bottom = Math.max(...own.map(r => r.v))
      const rows = bodyRows(page)
      const inHeading = r => r.file === h.file && r.line >= h.from && r.line <= h.to
      // stranded: nothing is typeset after the heading on its page (no text
      // row, no float, picture or rule), while content follows on a later page
      const after = sync.filter(r => r.page === page && (r.row || r.ink) && r.v > bottom && !inHeading(r))
      const later = sync.some(r => r.page > page && r.ink)
      if (after.length === 0 && later) {
        issues.push({ type: 'stranded_heading', page, detail: `heading "${h.title.slice(0, 60)}" (${h.file}:${h.from}) is the last content on page ${page}; its section starts on page ${page + 1}` })
      }
      // lines carried over: the page opens with 1-2 rows of a paragraph that
      // began on the previous page, then this heading
      const before = rows.filter(r => r.v < top && !inHeading(r))
      if (page > 1 && before.length > 0 && before.length <= 2) {
        const keys = new Set(before.map(r => `${r.file}:${r.line}`))
        const [key] = keys
        const continued = keys.size === 1 && sync.some(r => r.page === page - 1 && r.row && `${r.file}:${r.line}` === key)
        if (continued && new Set(before.map(r => r.v)).size === before.length) {
          issues.push({ type: 'lines_before_heading', page, detail: `page ${page} opens with ${before.length} line(s) of a paragraph from page ${page - 1} (${key}) before heading "${h.title.slice(0, 60)}"` })
        }
      }
    }

    for (const f of src.floats) {
      const pages = pagesOf(f.file, f.from, f.to)
      const page = pages.length === 1 ? pages[0] : null
      const refs = src.refs.filter(r => f.labels.includes(r.label) && !(r.file === f.file && r.from >= f.from && r.from <= f.to))
      const spans = refs.map(r => pagesOf(r.file, r.from, r.to)).filter(p => p.length)
      // the first reference is on a page in [lo, hi]; exact when lo === hi
      const lo = spans.length ? Math.min(...spans.map(p => p[0])) : null
      const hi = spans.length ? Math.min(...spans.map(p => p.at(-1))) : null
      const name = f.labels[0] ?? `${f.env} at ${f.file}:${f.from}`
      floats.push({ float: name, page, firstRefPage: lo != null && lo === hi ? lo : null })
      if (page != null && hi != null && page > hi) {
        issues.push({ type: 'float_after_reference', page, detail: `${name} is on page ${page} but first referenced on page ${lo === hi ? lo : `${lo}-${hi}`}` })
      }
    }

    for (let page = 1; page <= lastPage; page++) {
      if (!sync.some(r => r.page === page && r.ink)) {
        issues.push({ type: 'empty_page', page, detail: `nothing is typeset in the text block of page ${page} (at most a header, footer or page number)` })
      }
    }
  }

  // ── Compile log: what TeX reports ──
  // Every box whose content sticks out (beyond \hfuzz/\vfuzz, 0.1pt by
  // default), with the exact amount and source lines; its page via SyncTeX.
  const norm = f => (f ?? '').replace(/^\.\//, '') || src.root
  for (const t of log.typesetting ?? []) {
    if (!overfull(t.message)) continue
    const lines = reportLines(t.message) ?? (t.line ? [Number(t.line), Number(t.line)] : null)
    const file = norm(t.file)
    const pages = sync && lines && file ? pagesOfLines(sync, file, lines[0], lines[1]) : []
    const page = pages.length === 1 ? pages[0] : null
    const detail = `${t.message.split('\n')[0]}${t.line ? ` (${t.file ?? ''}:${t.line})` : ''}${page ? ` on page ${page}` : ''}`
    issues.push({ type: 'overfull_box', page, detail })
    issues.push({ type: 'overflow', page, detail })
  }
  for (const e of [...(log.errors ?? []), ...(log.warnings ?? [])]) {
    const msg = e.message ?? ''
    if (/File [`'][^']+' not found|cannot find image|Missing file/i.test(msg)) {
      issues.push({ type: 'missing_file', page: null, detail: msg.split('\n')[0] })
    } else if (UNDEFINED_REF.test(msg)) {
      issues.push({ type: 'undefined_reference', page: null, detail: msg.split('\n')[0] })
    }
  }

  const pages = pdf.pages.map(p => {
    const lines = toLines(p.spans).filter(l => l.text.trim())
    return {
      page: p.number,
      lines: lines.length,
      headings: headingsOn[p.number] ?? [],
      images: (p.images ?? []).length,
      fonts: [...new Set(p.spans.map(s => family(pdf.fonts[s.font])).filter(Boolean))],
      firstLine: lines[0]?.text.trim().slice(0, 80) ?? '',
      lastLine: lines.at(-1)?.text.trim().slice(0, 80) ?? '',
    }
  })

  return {
    pageCount: pdf.pages.length,
    bodyFontSize: bodySize,
    fonts: [...new Set(Object.values(pdf.fonts).map(family))],
    exactPages,
    floats,
    pages,
    issues,
  }
}

/**
 * Restrict an analysis to one page (issues without a page are kept: their
 * page is unknown, e.g. a missing file).
 *
 * @param {ReturnType<typeof analyzePdf>} facts
 * @param {number} page
 */
export function factsForPage(facts, page) {
  return {
    pageCount: facts.pageCount,
    page: facts.pages.find(p => p.page === page) ?? null,
    floats: facts.floats.filter(f => f.page === page || f.firstRefPage === page),
    issues: facts.issues.filter(i => i.page === page || i.page == null),
  }
}
