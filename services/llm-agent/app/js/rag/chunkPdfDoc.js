// @ts-check

/**
 * Chunker for CTAN package manuals distributed as PDF.
 *
 * Input is the output of poppler's `pdftotext -layout` (pages separated by
 * form feeds) plus the PDF outline (bookmarks) from `pdftohtml -xml`. Each
 * outline entry is one documented topic — a command, environment, option or
 * concept — so a chunk is the text from that heading up to the next one.
 * Chunks are never split.
 */

// Outline entries that are navigation, not documentation.
const FRONT_MATTER = /^(contents|table of contents|list of (tables|figures))$/i
// First title (numbering stripped) at which a dtx-style manual turns into the
// package implementation; everything from there on is dropped.
export const DEFAULT_STOP_AT =
  /^(the macros|the implementation|implementation|the code|the package code|index|change history)$/i

/**
 * @typedef {Object} OutlineItem
 * @property {string} title
 * @property {number} page  1-based
 */

/**
 * Parse the `<outline>` element of `pdftohtml -xml` output.
 * @param {string} xml
 * @returns {OutlineItem[]}
 */
export function parseOutline(xml) {
  const items = []
  for (const m of xml.matchAll(/<item page="(\d+)">([^<]*)<\/item>/g)) {
    items.push({ title: decodeTitle(m[2]), page: Number(m[1]) })
  }
  return items
}

/** @param {string} s */
function decodeTitle(s) {
  return s
    .replace(/'([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

const NUMBER_RE = /^((?:[A-Z]|\d+)(?:\.\d+)*)\s+(.*)$/

/**
 * Fallback for PDFs without bookmarks: recover numbered heading lines
 * ("2     The layout of formal tables") from the layout text. A candidate
 * must sit at the left margin with a wide gap after its number, must not end
 * in a page number (TOC lines), and its number must be a valid successor of
 * the previous heading (next sibling, first child, or next ancestor) — which
 * rejects footnotes, list items and stray numbers.
 * @param {string} text  `pdftotext -layout` output, form-feed separated pages
 * @returns {OutlineItem[]}
 */
export function outlineFromText(text) {
  const items = []
  /** @type {number[]} */
  let last = []
  let page = 1
  for (const line of text.split('\n')) {
    page += (line.match(/\f/g) ?? []).length
    const m = line
      .replace(/\f/g, '')
      .match(/^\s{0,20}(\d+(?:\.\d+)*)\s{2,}([A-Z][^\n]{2,70}?)\s*$/)
    if (!m || /\d$/.test(m[2]) || /\.{3}/.test(m[2])) continue
    const num = m[1].split('.').map(Number)
    if (!isSuccessor(last, num)) continue
    last = num
    items.push({ title: `${m[1]} ${m[2].replace(/\s+/g, ' ')}`, page })
  }
  return items
}

/** @param {number[]} prev @param {number[]} next */
function isSuccessor(prev, next) {
  if (prev.length === 0) return next.length === 1 && next[0] === 1
  // first child: prev + ".1"
  if (
    next.length === prev.length + 1 &&
    next[next.length - 1] === 1 &&
    prev.every((v, i) => v === next[i])
  )
    return true
  // next sibling of prev or of one of its ancestors
  for (let depth = prev.length; depth >= 1; depth--) {
    if (next.length !== depth) continue
    if (
      prev.slice(0, depth - 1).every((v, i) => v === next[i]) &&
      next[depth - 1] === prev[depth - 1] + 1
    )
      return true
  }
  return false
}

/**
 * @param {{ text: string, outline: OutlineItem[], source: string, url: string, stopAt?: RegExp | null, minChars?: number }} args
 * @returns {import('./chunkLatex2e.js').Chunk[]}
 */
export function chunkPdfDoc({
  text,
  outline,
  source,
  url,
  stopAt = DEFAULT_STOP_AT,
  minChars = 80,
}) {
  // Global line array with the first line index of every page.
  const lines = []
  const pageStart = [0]
  for (const page of text.split('\f')) {
    lines.push(...page.split('\n'))
    pageStart.push(lines.length)
  }
  const norm = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim()

  // Keep documentation entries only. The stop entry is kept as a sentinel so
  // the last documentation section ends where the implementation starts.
  const entries = []
  let stopped = false
  for (const item of outline) {
    const bare = item.title.replace(NUMBER_RE, '$2')
    if (FRONT_MATTER.test(bare)) continue
    entries.push(item)
    if (stopAt && stopAt.test(bare)) {
      stopped = true
      break
    }
  }

  // Locate each heading line, scanning forward from its page (or the previous
  // heading, whichever is later) so TOC entries earlier in the file can't match.
  let cursor = 0
  const located = entries.map(item => {
    const from = Math.max(cursor, pageStart[item.page - 1] ?? 0)
    const wanted = norm(item.title)
    const bare = norm(item.title.replace(NUMBER_RE, '$2'))
    let at = -1
    for (let i = from; i < lines.length; i++) {
      const n = norm(lines[i])
      if (n === wanted || n === bare) {
        at = i
        break
      }
    }
    if (at === -1) at = from
    cursor = at + 1
    return { ...item, line: at }
  })

  /** @type {Map<string, string>} number → bare title, for breadcrumbs */
  const titleByNumber = new Map()
  const seenIds = new Set()
  const chunks = []
  located.forEach((item, i) => {
    if (stopped && i === located.length - 1) return // the sentinel itself
    const end = i + 1 < located.length ? located[i + 1].line : lines.length
    const body = lines
      .slice(item.line + 1, end)
      .map(l => l.replace(/^\s+/, ''))
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()

    const m = item.title.match(NUMBER_RE)
    const number = m ? m[1] : null
    const bare = m ? m[2] : item.title
    if (number) titleByNumber.set(number, bare)

    const crumb = [`${source} package`]
    if (number) {
      const parts = number.split('.')
      for (let k = 1; k < parts.length; k++) {
        const parent = titleByNumber.get(parts.slice(0, k).join('.'))
        if (parent) crumb.push(parent)
      }
    }
    crumb.push(bare)

    if (body.length < minChars) return
    let id = `${source}:${number ?? slug(bare)}`
    for (let n = 2; seenIds.has(id); n++)
      id = `${source}:${number ?? slug(bare)}-${n}`
    seenIds.add(id)

    chunks.push({
      id,
      source,
      anchor: `page=${item.page}`,
      title: item.title,
      breadcrumb: crumb.join(' > '),
      url: `${url}#page=${item.page}`,
      text: `# ${item.title}\n\n${body}`,
    })
  })
  return chunks
}

/** @param {string} s */
function slug(s) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  )
}
