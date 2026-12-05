// @ts-check

import { parseDocument } from 'htmlparser2'

/**
 * Chunker for the Texinfo-generated HTML of the unofficial LaTeX2e reference
 * manual (https://tug.org/texinfohtml/latex2e.html).
 *
 * The manual is a tree of `<div class="<level>-level-extent" id="<anchor>">`
 * nodes (chapter > section > subsection), one per command or environment.
 * Each node's *own* content (the text before its first child node) becomes
 * exactly one chunk, rendered as markdown. Nodes are never split: the manual
 * is not continuous prose, so a chunk is the unit of meaning (a command), the
 * encoder embeds its head, and the full text is what the agent gets back.
 */

export const LATEX2E_URL = 'https://tug.org/texinfohtml/latex2e.html'

const LEVEL_RE =
  /^(chapter|section|subsection|subsubsection|appendix|unnumbered)-level-extent$/
// Nodes whose own content is navigation, not documentation.
const SKIP_ANCHORS = new Set(['Top', 'Index'])
// Texinfo chrome inside a node that must never reach the chunk text.
const SKIP_CLASSES = new Set([
  'nav-panel',
  'mini-toc',
  'copiable-link',
  'index-entry-id',
  'anchor',
  'region-shortcontents',
  'region-contents',
])
const CODE_TAGS = new Set(['code', 'samp', 'kbd', 'tt'])

/**
 * @typedef {Object} Chunk
 * @property {string} id          `${source}:${anchor}` — stable across re-indexing
 * @property {string} source      corpus id, 'latex2e' for the manual (package name for CTAN docs)
 * @property {string} anchor      HTML id of the manual node
 * @property {string} title       heading text incl. section number, e.g. "8.19.2 \multiput"
 * @property {string} breadcrumb  ancestor titles without numbers, e.g. "Environments > picture > \multiput"
 * @property {string} url         deep link into the online manual
 * @property {string} text        markdown: "# <title>\n\n<blocks>"
 */

/**
 * @param {string} html
 * @param {{ minChars?: number, baseUrl?: string }} [opts]
 * @returns {Chunk[]}
 */
export function chunkLatex2e(html, opts = {}) {
  const { minChars = 80, baseUrl = LATEX2E_URL } = opts
  const doc = parseDocument(html)
  /** @type {Chunk[]} */
  const chunks = []

  /**
   * @param {any} el  a level-extent element
   * @param {string[]} trail  breadcrumb titles of the ancestors
   */
  function visitNode(el, trail) {
    const anchor = el.attribs.id ?? ''
    const heading = el.children.find(
      c => c.type === 'tag' && /^h[1-6]$/.test(c.name)
    )
    const title = heading ? inline(heading, false) : anchor
    const crumb = [...trail, title.replace(/^([A-Z]|\d+)(\.\d+)*\s+/, '')]

    /** @type {string[]} */
    const blocks = []
    for (const child of el.children) {
      if (isLevelNode(child)) {
        visitNode(child, crumb)
      } else if (!SKIP_ANCHORS.has(anchor) && child !== heading) {
        blocks.push(...renderBlocks(child))
      }
    }

    if (SKIP_ANCHORS.has(anchor)) return
    if (blocks.join('\n\n').length < minChars) return

    chunks.push({
      id: `latex2e:${anchor}`,
      source: 'latex2e',
      anchor,
      title,
      breadcrumb: crumb.join(' > '),
      url: `${baseUrl}#${anchor}`,
      text: `# ${title}\n\n${blocks.join('\n\n')}`,
    })
  }

  /** @param {any} node */
  function walk(node) {
    for (const child of node.children ?? []) {
      if (isLevelNode(child)) visitNode(child, [])
      else if (child.type === 'tag') walk(child)
    }
  }
  walk(doc)
  return chunks
}

/** @param {any} node */
function isLevelNode(node) {
  return (
    node.type === 'tag' &&
    node.name === 'div' &&
    LEVEL_RE.test(node.attribs.class ?? '')
  )
}

/** @param {any} el */
function classes(el) {
  return (el.attribs?.class ?? '').split(/\s+/)
}

/** @param {any} el */
function skipped(el) {
  return (
    el.type === 'tag' &&
    (el.name === 'hr' || classes(el).some(c => SKIP_CLASSES.has(c)))
  )
}

/**
 * Render one DOM node into zero or more markdown blocks.
 * @param {any} node
 * @returns {string[]}
 */
function renderBlocks(node) {
  if (node.type === 'text') {
    const t = collapse(node.data)
    return t ? [t] : []
  }
  if (node.type !== 'tag' || skipped(node)) return []

  switch (node.name) {
    case 'p': {
      const t = inline(node, true)
      return t ? [t] : []
    }
    case 'pre':
      return [fence(rawText(node))]
    case 'dl':
      return renderDefinitionList(node)
    case 'table':
      return [renderTable(node)]
    case 'ul':
    case 'ol':
      return [renderList(node)]
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
      return [`## ${inline(node, true)}`]
    default: {
      // div.example, div.float, dd, td, ... — transparent containers
      /** @type {string[]} */
      const out = []
      for (const child of node.children) out.push(...renderBlocks(child))
      return out
    }
  }
}

/** @param {any} dl */
function renderDefinitionList(dl) {
  /** @type {string[]} */
  const out = []
  let current = null
  for (const child of dl.children) {
    if (child.type !== 'tag') continue
    if (child.name === 'dt') {
      const term = `**${inline(child, true)}**`
      // Consecutive <dt>s share one <dd>: keep them on separate lines.
      current =
        current && current.pending
          ? { text: `${current.text}\n${term}`, pending: true }
          : { text: term, pending: true }
      if (
        out.length &&
        out[out.length - 1] === current.text.split('\n').slice(0, -1).join('\n')
      )
        out.pop()
      out.push(current.text)
    } else if (child.name === 'dd') {
      const body = renderBlocks(child).join('\n\n')
      if (current) {
        out[out.length - 1] = `${current.text}\n${body}`
        current = null
      } else if (body) {
        out.push(body)
      }
    }
  }
  return out
}

/** @param {any} table */
function renderTable(table) {
  /** @type {string[][]} */
  const rows = []
  let headerRows = 0
  const visit = (/** @type {any} */ el, /** @type {boolean} */ inHead) => {
    for (const child of el.children ?? []) {
      if (child.type !== 'tag') continue
      if (child.name === 'tr') {
        const cells = child.children
          .filter(c => c.type === 'tag' && (c.name === 'td' || c.name === 'th'))
          .map(c => inline(c, true))
        rows.push(cells)
        if (inHead) headerRows++
      } else {
        visit(child, inHead || child.name === 'thead')
      }
    }
  }
  visit(table, false)
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map(r => r.length))
  const line = (/** @type {string[]} */ cells) =>
    `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`
  const out = [line(rows[0]), line(Array(width).fill('---'))]
  for (const r of rows.slice(headerRows > 0 ? headerRows : 1)) out.push(line(r))
  return out.join('\n')
}

/** @param {any} list */
function renderList(list) {
  const ordered = list.name === 'ol'
  const items = list.children.filter(c => c.type === 'tag' && c.name === 'li')
  return items
    .map((li, i) => `${ordered ? `${i + 1}.` : '-'} ${inline(li, true)}`)
    .join('\n')
}

/**
 * Flatten an element to one line of text. `code` wraps <code>/<samp>/<kbd>
 * in backticks; titles and breadcrumbs pass false for plain text.
 * @param {any} el
 * @param {boolean} code
 */
function inline(el, code) {
  return collapse(inlineRaw(el, code))
}

/** @param {any} node @param {boolean} code @returns {string} */
function inlineRaw(node, code) {
  if (node.type === 'text') return node.data
  if (node.type !== 'tag' || skipped(node)) return ''
  if (node.name === 'br') return '\n'
  if (node.name === 'pre') return `\n${fence(rawText(node))}\n`
  const body = node.children.map(c => inlineRaw(c, code)).join('')
  if (code && CODE_TAGS.has(node.name) && body.trim())
    return `\`${body.trim()}\``
  return body
}

/** Verbatim text content (for <pre>), entities already decoded by the parser. */
function rawText(/** @type {any} */ node) {
  if (node.type === 'text') return node.data.replace(/ /g, ' ')
  if (node.type !== 'tag') return ''
  return node.children.map(rawText).join('')
}

/** @param {string} code */
function fence(code) {
  return `\`\`\`latex\n${code.replace(/\n+$/, '')}\n\`\`\``
}

/** @param {string} s */
function collapse(s) {
  return s.replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
}
