// @ts-check

import { listAnchors } from '../latex/structure.js'
import { tableSizes } from '../latex/tables.js'
import { describeFile } from './context.js'
import { contentOf } from './draft.js'

/**
 * What the planner sees of the project. It starts from a map and reads the
 * rest itself; the view remembers the lines it was shown, because it may only
 * order regions whose text it knows.
 */

const IN_MAP = new Set(['file', 'preamble', 'body', 'section'])

/** @param {import('../latex/structure.js').Anchor} a @param {string} [text] the region's text, to say how big its tables are */
const showAnchor = (a, text = '') => {
  const tables = a.kind === 'env' ? tableSizes(text) : []
  const size = tables.length ? `  (${tables.map(t => `${t.rows} rows, the header included, × ${t.cols} columns`).join('; ')})` : ''
  return `  ${a.id.padEnd(16)} lines ${a.fromLine}-${a.toLine}  ${a.title}${size}`
}

export class View {
  /** @param {import('./draft.js').Draft} draft */
  constructor(draft) {
    this.draft = draft
    /** @type {Map<string, Set<number>>} path → lines shown */
    this.shown = new Map()
  }

  /** Every file, with its size, parts and sections. */
  map() {
    const files = (this.draft.ctx.context?.files ?? []).map(f => {
      const file = this.draft.file(f.path)
      if (!file) return describeFile(this.draft, f)
      const anchors = listAnchors(contentOf(file)).filter(a => IN_MAP.has(a.kind) || a.id.startsWith('env:thebibliography'))
      return [describeFile(this.draft, f), ...anchors.map(a => showAnchor(a))].join('\n')
    })
    return files.join('\n') || '(no files)'
  }

  /**
   * The numbered lines, with the paragraphs and environments in them. They come
   * from the draft, not the live document: ids and line numbers refer to it.
   * @param {string} path
   * @param {number} [fromLine]  1-based, inclusive
   * @param {number} [toLine]
   * @returns {string|null} null: the draft has no such file or lines
   */
  show(path, fromLine = 1, toLine = Infinity) {
    const file = this.draft.file(path)
    if (!file) return null
    const content = contentOf(file)
    const lines = content.split('\n').slice(fromLine - 1, toLine)
    if (!lines.length) return null
    const shown = this.shown.get(path) ?? new Set()
    this.shown.set(path, shown)
    const text = lines.map((line, i) => {
      shown.add(fromLine + i)
      return `${fromLine + i}: ${line}`
    })
    const anchors = listAnchors(content).filter(a => !IN_MAP.has(a.kind) && a.fromLine <= toLine && a.toLine >= fromLine)
    return [text.join('\n'), anchors.length && `Regions in these lines:\n${anchors.map(a => showAnchor(a, content.slice(a.from, a.to))).join('\n')}`].filter(Boolean).join('\n\n')
  }

  /**
   * Does the region have text the planner was not shown?
   * @param {string} path
   * @param {import('../latex/structure.js').Anchor} at
   */
  hides(path, at) {
    const file = this.draft.file(path)
    const content = file ? contentOf(file) : ''
    if (!content.slice(at.from, at.to).trim()) return false
    const shown = this.shown.get(path)
    return content.split('\n').some((line, i) => i + 1 >= at.fromLine && i + 1 <= at.toLine && line.trim() && !shown?.has(i + 1))
  }
}
