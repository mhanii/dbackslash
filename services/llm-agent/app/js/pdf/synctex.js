// @ts-check
import zlib from 'node:zlib'

/**
 * SyncTeX records of a build, as the box tree TeX shipped out, reduced to
 * what page-level facts need. LaTeX ships each page as
 *   page box → … → [ header, text block, footer ]
 * (packages such as hyperref add wrapping levels); the text block is the
 * tallest vertical box at the first level with two non-empty parts. Header and footer boxes link to whatever source line
 * was current at shipout, so only records inside the text block are content.
 *
 * Per record: page, source file (project-relative, null outside the project),
 * line, baseline v (sp from the page top) and
 *   inBlock  inside the text block
 *   row      a line of text: a horizontal box directly in the text block, or
 *            in a column of a two-column page (paragraph lines, displays,
 *            headings). All lines of one paragraph link to one source line.
 *   ink      something TeX placed with extent: glyphs or math, a rule with
 *            area, or a box with area that is not a row or a container of
 *            rows (an image, a picture, a float). A strut (zero width) or an
 *            empty \mbox (zero height) is no ink.
 *
 * @typedef {{page: number, file: string|null, line: number, v: number, inBlock: boolean, row: boolean, ink: boolean}} SyncRecord
 * @typedef {{page: number, file: string|null, line: number, side: 'left'|'right', by: number}} Protrusion
 *   a box in the text block reaching past its left or right edge (\textwidth), by `by` sp
 */

// TeX's own allowance before it calls a box overfull (\hfuzz, 0.1pt)
const HFUZZ = 6554


/** Project-relative path of a CLSI compile-dir input, or null. */
const projectPath = abs => /\/compiles\/[^/]+\/(?:\.\/)?(.+)$/.exec(abs)?.[1] ?? null

const RECORD_RE = /^([[(hvxkg$r])(\d+),(\d+):(-?\d+),(-?\d+)(?::(-?\d+),(-?\d+),(-?\d+))?/

/**
 * @param {string} text  decompressed SyncTeX file
 * @param {Protrusion[]} [protrusions]  filled with the boxes that reach past the text block
 * @returns {SyncRecord[]}
 */
export function parseSynctex(text, protrusions = []) {
  /** @type {Record<string, string|null>} */
  const inputs = {}
  /** @type {SyncRecord[]} */
  const out = []
  /**
   * @typedef {{kind: string, file: string|null, line: number, h: number, v: number, w: number, hd: number, parent: Node|null, children: Node[]}} Node
   * @type {Node[]} records of the current page, in order
   */
  let nodes = []
  let page = 0
  /** @type {Node[]} */
  const stack = []

  const finishPage = () => {
    // Descend through the single non-empty vertical box (hyperref and
    // others wrap the page) to the level holding header, text block and
    // footer (at least two non-empty parts); the block is the tallest
    // vertical box there.
    let block = null
    for (let n = nodes.find(x => x.parent == null && x.kind === '['); n; ) {
      const vs = n.children.filter(c => c.kind === '[' && c.w > 0 && c.hd > 0)
      const hs = n.children.filter(c => c.kind === '(' && c.w > 0)
      if (vs.length + hs.length >= 2) {
        block = vs.sort((a, b) => b.hd - a.hd)[0] ?? null
        break
      }
      n = vs.length === 1 ? vs[0] : undefined
    }
    const within = n => {
      for (let p = n.parent; p; p = p.parent) if (p === block) return true
      return false
    }
    // a column: a vertical box in a horizontal box directly in the block
    const isColumn = n => n.kind === '[' && n.parent?.kind === '(' && n.parent.parent === block
    const isRow = n => n.kind === '(' && (n.parent === block || (n.parent != null && isColumn(n.parent)))
    const inZeroWidth = n => {
      for (let p = n.parent; p && p !== block; p = p.parent) if (p.w === 0) return true
      return false
    }
    /** containers of rows (the two-column wrapper, the columns) are not ink */
    const holdsRows = n => n.children.some(c => isRow(c) || holdsRows(c))
    for (const n of nodes) {
      const inBlock = !!block && within(n)
      const row = inBlock && isRow(n)
      const extent = n.w > 0 && n.hd > 0
      const ink =
        inBlock &&
        !row &&
        (n.kind === 'x' || n.kind === '$' || (n.kind === 'r' && extent) || ('([hv'.includes(n.kind) && extent && !holdsRows(n)))
      out.push({ page, file: n.file, line: n.line, v: n.v, inBlock, row, ink })
      // a box with extent in the text block (a picture, a minipage, a
      // table) that TeX placed beyond its edges, e.g. inside \makebox or
      // \resizebox, which TeX does not report as overfull
      // Not inside a zero-width box: graphicx scales and rotates by a PDF
      // transformation inside one (the box tree keeps the unscaled size),
      // and \rlap, \llap and margin notes put their content there on
      // purpose. The geometry there is not the page's, so nothing is said.
      if (block && inBlock && '(['.includes(n.kind) && n.w > 0 && n.hd > 0 && !inZeroWidth(n)) {
        const left = block.h - n.h
        const right = n.h + n.w - (block.h + block.w)
        if (left > HFUZZ || right > HFUZZ) {
          protrusions.push({ page, file: n.file, line: n.line, side: left > right ? 'left' : 'right', by: Math.max(left, right) })
        }
      }
    }
    nodes = []
    stack.length = 0
  }

  for (const line of text.split('\n')) {
    if (line.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(line)
      if (m) inputs[m[1]] = projectPath(m[2])
      continue
    }
    const c = line[0]
    if (c === '{') {
      page = Number(line.slice(1))
      continue
    }
    if (c === '}') {
      if (page) finishPage()
      page = 0
      continue
    }
    if (!page) continue
    if (c === ']' || c === ')') {
      stack.pop()
      continue
    }
    const m = RECORD_RE.exec(line)
    if (!m) continue
    const parent = stack.at(-1) ?? null
    /** @type {Node} */
    const node = {
      kind: c,
      file: inputs[m[2]] ?? null,
      line: Number(m[3]),
      h: Number(m[4]),
      v: Number(m[5]),
      w: Number(m[6] ?? 0),
      hd: Number(m[7] ?? 0) + Number(m[8] ?? 0),
      parent,
      children: [],
    }
    parent?.children.push(node)
    nodes.push(node)
    if (c === '[' || c === '(') stack.push(node)
  }
  return out
}

/**
 * @param {string|null|undefined} base64  gzipped SyncTeX, as CLSI pdf-text returns it
 * @param {Protrusion[]} [protrusions]  filled with the boxes that reach past the text block
 * @returns {SyncRecord[]|null}
 */
export function decodeSynctex(base64, protrusions) {
  if (!base64) return null
  try {
    return parseSynctex(zlib.gunzipSync(Buffer.from(base64, 'base64')).toString('utf8'), protrusions)
  } catch {
    return null
  }
}

/**
 * Pages holding text-block records from `file` lines from..to, ascending.
 * @param {SyncRecord[]} records
 * @param {string} file
 * @param {number} from
 * @param {number} [to]
 */
export function pagesOfLines(records, file, from, to = from) {
  const pages = new Set()
  for (const r of records) if (r.inBlock && r.file === file && r.line >= from && r.line <= to) pages.add(r.page)
  return [...pages].sort((a, b) => a - b)
}
