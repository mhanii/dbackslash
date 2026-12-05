// @ts-check
import { maskComments, matchBrace } from '../latex/structure.js'

/**
 * Source structure the exact PDF facts need: sectioning headings, floats with
 * their labels, and references to labels, found in the document body.
 * Everything comes from the LaTeX source, not from how the PDF looks.
 *
 * @typedef {{file: string, from: number, to: number}} Span   1-based lines
 * @typedef {Span & {title: string, level: string}} Heading
 * @typedef {Span & {env: string, labels: string[]}} Float
 * @typedef {Span & {label: string}} Ref
 */

const HEADING_RE = /\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{/g
const FLOAT_RE = /\\begin\s*\{(figure\*?|table\*?|wrapfigure|wraptable|sidewaysfigure|sidewaystable)\}/g
const REF_RE = /\\(?:ref|cref|Cref|autoref|Autoref|vref|nameref|pageref|subref)\*?\s*\{([^}]+)\}|\\hyperref\s*\[([^\]]+)\]/g

/** 1-based line of an offset. */
const lineAt = (text, offset) => text.slice(0, offset).split('\n').length

/**
 * @param {Record<string, string>} files  project text files, path → content
 */
export function sourceStructure(files) {
  /** @type {Heading[]} */
  const headings = []
  /** @type {Float[]} */
  const floats = []
  /** @type {Ref[]} */
  const refs = []
  const root = Object.keys(files).find(p => /\\documentclass/.test(maskComments(files[p]))) ?? null
  /** @type {Record<string, number>} first body line per .tex file */
  const bodyFrom = {}
  for (const [file, content] of Object.entries(files)) {
    if (!file.endsWith('.tex')) continue
    const masked = maskComments(content)
    if (file === root) {
      const begin = masked.indexOf('\\begin{document}')
      if (begin === -1) continue
      bodyFrom[file] = lineAt(masked, begin) + 1
    } else bodyFrom[file] = 1
    const start = bodyFrom[file]
    for (const m of masked.matchAll(HEADING_RE)) {
      const open = m.index + m[0].length - 1
      const end = matchBrace(masked, open)
      if (end === -1 || lineAt(masked, m.index) < start) continue
      headings.push({ file, from: lineAt(masked, m.index), to: lineAt(masked, end), level: m[1], title: content.slice(open + 1, end - 1).trim() })
    }
    for (const m of masked.matchAll(FLOAT_RE)) {
      const close = masked.indexOf(`\\end{${m[1]}}`, m.index)
      if (close === -1) continue
      const body = masked.slice(m.index, close)
      const labels = [...body.matchAll(/\\label\s*\{([^}]+)\}/g)].map(l => l[1].trim())
      floats.push({ file, env: m[1], from: lineAt(masked, m.index), to: lineAt(masked, close), labels })
    }
    for (const m of masked.matchAll(REF_RE)) {
      const line = lineAt(masked, m.index)
      for (const label of (m[1] ?? m[2]).split(',')) refs.push({ file, from: line, to: line, label: label.trim() })
    }
  }
  return { root, headings, floats, refs }
}
