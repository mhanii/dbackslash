// @ts-check

import { missingPackages } from '../latex/ops.js'
import { listAnchors } from '../latex/structure.js'
import { errorLine, source, tooBig, whenAllowed } from './checks.js'
import { contentOf } from './draft.js'

/**
 * The tasks "fix-errors" and "fit" name no region: code compiles the project
 * and finds them. Every error, and everything too big for the page, becomes a
 * task on the smallest region that holds it, with an order in case the
 * executor must write it. Which of the two happens is decided by the methods
 * of latex.hddl, on the facts found here.
 *
 * @typedef {{id: string, path: string, anchor: string, intent: string, features: any[], checks: any[], deps: any[], solo: boolean}} RawOrder
 * @typedef {{tasks: string[][], orders: RawOrder[], facts: Record<string, (id: string) => boolean>, packages: Record<string, Array<[string, string]>>}} Diagnosis
 */

const MAX_FOUND = 6

/**
 * @param {string[][]} asked  the plan's fix-errors and fit tasks
 * @param {import('./draft.js').Draft} draft
 * @param {import('./checks.js').Build['compile']} compile
 * @returns {Promise<(Diagnosis & {error?: undefined}) | {error: string}>}
 */
export async function diagnose(asked, draft, compile) {
  const compiled = await whenAllowed(() => compile({}, draft.ctx))
  /** @type {Diagnosis} */
  const found = { tasks: [], orders: [], packages: {}, facts: {} }
  const images = new Set()
  /** @param {string} name @param {import('./draft.js').DraftFile} file @param {import('../latex/structure.js').Anchor} at @param {string} intent */
  const add = (name, file, at, intent) => {
    const id = `${file.path} ${at.id}` // the reply to the user names it
    const same = found.orders.find(o => o.id === id)
    if (!same) found.orders.push({ id, path: file.path, anchor: at.id, intent, features: [], checks: [], deps: [], solo: false })
    else if (!same.intent.includes(intent)) same.intent += `\n${intent}`
    if (!found.tasks.some(t => t[0] === name && t[1] === id)) found.tasks.push([name, id])
    return id
  }

  for (const [task, path, anchor] of asked) {
    if (task === 'fix-errors') {
      const errors = compiled.errors ?? []
      if (!errors.length) return { error: compiled.success ? 'fix-errors: the project compiles without errors. Tell the user' : `fix-errors: there is no PDF, and no error in the log: ${compiled.hint ?? compiled.status}` }
      // the log does not place every error: those follow from another one, or nothing is placed
      const placed = errors.map(e => ({ e, line: errorLine(e), ...source(e, draft) })).filter(p => p.file && p.lines[p.line - 1]?.trim())
      if (!placed.length) return { error: `fix-errors: the log does not say where the errors are, so order the region yourself: ${errors.slice(0, 3).map(e => String(e.message).split('\n')[0]).join('; ')}` }
      for (const { e, line, file, lines } of placed.slice(0, MAX_FOUND)) {
        const missing = missingPackages(lines[line - 1], draft.root?.text ?? '')
        const at = regionAt(contentOf(file), line)
        const id = add('fix-error', file, at, `Fix this compile error, and change nothing else: ${String(e.message).split('\n')[0]}, at the line: ${lines[line - 1].trim().slice(0, 200)}. (If an error before it causes it, there is nothing to fix here.)`)
        // a region lacks only packages when that explains all its errors
        found.packages[id] = missing.length && found.packages[id]?.length !== 0 ? [...(found.packages[id] ?? []), ...missing] : []
      }
    } else {
      const file = draft.file(path)
      const scope = file && listAnchors(contentOf(file)).find(a => a.id === anchor)
      if (!file || !scope) return { error: `fit: ${path} ${anchor} does not exist (use an id from the map or read_file)` }
      const boxes = tooBig(compiled, draft).filter(b => b.file === file && b.from >= scope.fromLine && b.from <= scope.toLine)
      if (!boxes.length) return { error: `fit: the log reports nothing there that is too wide or too high. Look at the page with pdf_facts, or order the region yourself` }
      for (const b of boxes.slice(0, MAX_FOUND)) {
        const content = contentOf(file)
        const at = regionAt(content, b.from)
        const text = content.slice(at.from, at.to)
        const id = add('fit-region', file, at, `This is ${Math.round(b.pt)}pt too ${b.high ? 'high for the page' : 'wide for the text'}: make it fit, and keep all its content. ${advice(text, b.high)}`)
        if (!b.high && (text.match(/\\includegraphics/g) ?? []).length === 1 && !/\\begin\{(tabular|tikzpicture|minipage|subfigure)/.test(text)) images.add(id)
      }
    }
  }
  found.facts['lacks-package'] = id => !!found.packages[id]?.length
  found.facts['one-image'] = id => images.has(id)
  return found
}

/** @param {string} text @param {boolean} high */
function advice(text, high) {
  const table = /\\begin\{(tabular|longtable)/.test(text)
  if (high) return table ? 'Let the table continue on the next page (longtable), with its header repeated.' : 'Split it in two, or tighten it.'
  return table ? 'Let the long cells wrap (tabularx or p columns that add up to the text width), with a smaller font and less space between columns if they are many.' : ''
}

/**
 * The region to rewrite for a problem at a line: the outermost environment
 * there, else its section, else what is left.
 * @param {string} content
 * @param {number} line
 */
function regionAt(content, line) {
  const here = listAnchors(content).filter(a => a.fromLine <= line && line <= a.toLine)
  const largest = kind => here.filter(a => a.kind === kind).sort((a, b) => b.to - b.from - (a.to - a.from))
  return largest('env')[0] ?? largest('section').at(-1) ?? largest('preamble')[0] ?? largest('body')[0] ?? here[0]
}
