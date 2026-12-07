// @ts-check

import { generateText } from 'ai'
import { addTikzLibrary, missingTikzLibraries, addBibliography, addBibResource, addClassOption, addEntry, addPackage, entryKind, fitImages, missingPackages, renameReferences, stem, takePackages, takesEntry } from '../latex/ops.js'
import { maskComments } from '../latex/structure.js'
import { deleteFile } from '../tools/delete_file.js'
import { moveFile } from '../tools/move_file.js'
import { CHECKS, judge } from './checks.js'
import { mayWritePreamble, showProject } from './context.js'
import { contentOf } from './draft.js'

/**
 * Carry out a plan on the draft:
 *   1. code does the actions that need no writing (packages, entries, files);
 *   2. the executor LLM writes the groups of orders (schedule.js), each as soon
 *      as the ones it needs are there; a group is saved when it is written;
 *   3. the project is compiled and judged (checks.js);
 *   4. while something fails, one call repairs the regions that fail, from the
 *      best draft so far.
 */

const MAX_REPAIRS = 2
const BIB_FILE = 'references.bib'

/**
 * The actions of latex.hddl that code does. `write` is the executor's.
 * @type {Record<string, (draft: import('./draft.js').Draft, plan: import('./plan.js').Plan, ...args: string[]) => void|Promise<string|void>>}
 */
const ACTIONS = {
  write() {},
  'load-part': (draft, plan, id, path) => {
    const file = draft.file(path)
    const place = file?.segments.find(s => s.id === `load:${id}`)
    const part = plan.orders.find(o => o.id === id)
    if (!file || !place || !part) return
    // like the other parts of that file
    const command = /^[^%\n]*\\include\{/m.test(contentOf(file)) ? 'include' : 'input'
    place.text = apart(file, place, `\\${command}{${stem(part.path)}}`)
  },
  'load-package': (draft, _, name, options) => onRoot(draft, text => addPackage(text, name, options)),
  'set-class-option': (draft, _, option) => onRoot(draft, text => addClassOption(text, option)),
  'load-missing': (draft, plan, id) => {
    for (const [name, options] of plan.packages[id]) onRoot(draft, text => addPackage(text, name, options))
  },
  'scale-image': (draft, _, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (segment) segment.text = fitImages(segment.text)
  },
  'set-up-bibliography': (draft, _, kind) => {
    const end = draft.segments.filter(s => maskComments(s.text).includes('\\end{document}')).at(0)
    if (!end) return
    end.text = addBibliography(end.text, draft.root?.text ?? '', kind, BIB_FILE)
    if (kind !== 'bibtex') return
    draft.addFile(BIB_FILE, null)
    onRoot(draft, text => addBibResource(text, BIB_FILE))
  },
  'insert-entry': (draft, plan, key) => {
    const entry = plan.bibEntries[key]
    const target = draft.files.flatMap(f => f.segments.filter(s => takesEntry(f.path, s.text, entryKind(entry)))).at(-1)
    if (target) target.text = addEntry(target.text, key, entry)
  },
  'update-references': (draft, _, from, to) => {
    for (const s of draft.segments) s.text = renameReferences(s.text, from, to)
  },
  'move-file': async (draft, _, from, to) => {
    const result = await moveFile({ oldPath: from, newPath: to }, draft.ctx)
    if (result !== 'Moved.') throw new Error(result)
    const file = draft.file(from)
    if (file) file.path = to
  },
  'delete-file': async (draft, _, path) => {
    const result = await deleteFile({ path }, draft.ctx)
    if (result !== 'Deleted.') throw new Error(result)
    draft.files = draft.files.filter(f => f.path !== path)
  },
}

/**
 * Text for an empty segment, with a blank line between it and its neighbours.
 * @param {import('./draft.js').DraftFile} file
 * @param {import('./draft.js').Segment} segment
 * @param {string} text
 */
function apart(file, segment, text) {
  const i = file.segments.indexOf(segment)
  const join = segments => segments.map(s => s.text).join('')
  const [before, after] = [join(file.segments.slice(0, i)), join(file.segments.slice(i + 1))]
  const start = !before.trim() || /\n[ \t]*\n[ \t]*$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  return `${start}${text.trim()}\n${!after.trim() || /^\s*\n/.test(after) || /^\s*\\end\{document\}/.test(after) ? '' : '\n'}`
}

function onRoot(draft, change) {
  if (draft.root) draft.root.text = change(draft.root.text)
}

const SYSTEM = `You are the executor of a LaTeX editing system. A planner has decided what changes; you write it. For each work order, rewrite its region so it does exactly what the intent says, gives the user everything asked for there, and meets its checks. Where the intent suggests another construct than "How to build them" and the request does not ask for it, follow "How to build them". Keep everything in the region that the intent does not ask to change exactly as it is. An empty region is a place for new text: write only that, not what is around it. Write valid LaTeX for the document's engine. The packages the project needs are already loaded, and others you use are loaded for you: write \\usepackage only in a preamble you were given, and keep the ones it has. Everything must fit the text width: a table's column widths plus 2\\tabcolsep per column add up to at most \\linewidth, and a column with more than a few words per cell is one that wraps (p or X), never l, c or r. \\linewidth is the width of the innermost minipage, subfigure or p{..} cell, and inside a minipage or subfigure so is \\textwidth: content that fills the box is \\linewidth wide, not a fraction of the page again.

When failures are listed, the regions hold your previous text: fix only what fails and keep the rest as it is.

A marked "preamble:<file>" region is there in case you need it: rewrite it only for settings of the whole document or commands your text uses (the style of headings, captions or page headers; own commands and colours), and keep what it has.

Reply with one block per region you write, containing the COMPLETE new text of that region (not a diff), and nothing else:
<region id="w1">
...new text...
</region>`

/** @param {import('./plan.js').Order} o */
const showOrder = o => {
  const slots = f => Object.entries(f).filter(([k, v]) => k !== 'kind' && v !== false && v !== '').map(([k, v]) => (v === true ? k : `${k}: ${JSON.stringify(v)}`))
  const block = (title, items) => (items.length ? `${title}:\n${items.map(i => `- ${i}`).join('\n')}\n` : '')
  const after = o.deps.filter(d => d.order).map(d => `${d.order}: ${d.why}`)
  return `<order id="${o.id}" path="${o.path}"${o.anchor === 'new' ? ' new file' : ''}>
Intent: ${o.intent}
${block('What the user asked for here, in full (the intent may not say all of it)', o.items)}${block('Builds on the new text of', after)}${block('Features', o.features.map(f => `${f.kind}: ${slots(f).join(', ')}`))}${block('How to build them', o.how)}${block("Checks on the region's new text", o.checks.map(c => CHECKS[c.kind].says(c.params)))}</order>`
}

/**
 * @param {string} request
 * @param {import('./draft.js').Draft} draft
 * @param {import('./plan.js').Plan} plan
 * @param {import('./plan.js').Order[]} orders  the ones to write
 * @param {string[]} failures  of the draft, when this is a repair
 * @param {string[]} worse     what the last repair led to, when it was undone
 */
export function writePrompt(request, draft, plan, orders, failures = [], worse = []) {
  const others = plan.orders.filter(o => !orders.includes(o))
  return [
    `User request:\n${request}`,
    ...showProject(draft, plan, orders, failures.length > 0),
    `Work orders:\n${orders.map(showOrder).join('\n\n')}`,
    others.length && `Others do the rest of the request, so do not write it:\n${others.map(o => `- ${o.path} ${o.anchor}: ${o.intent.split('\n')[0].slice(0, 200)}`).join('\n')}`,
    plan.checks.length && `Checks on the whole project:\n${plan.checks.map(c => `- ${CHECKS[c.kind].says(c.params)}`).join('\n')}`,
    failures.length && `Failures of the current text:\n${failures.map(f => `- ${f}`).join('\n')}`,
    worse.length && `An earlier attempt to fix them was undone because it led to this:\n${worse.map(f => `- ${f}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * A region in a reply. Models also write curly quotes, or close it with the
 * marker of the prompt. One that is not closed at all was cut off: not taken.
 */
const REGION = /<region\s+id=["'“”]([^"'“”]+)["'“”][^>]*>\n?([\s\S]*?)\n?(?:<\/region>|%%<<< END \1[ \t]*(?=\n|$))/g

/**
 * Put the executor's regions in the draft.
 * @param {string} reply
 * @param {import('./draft.js').Draft} draft
 * @param {(id: string) => boolean} may  the regions it was given
 */
export function applyReply(reply, draft, may) {
  for (const [, id, block] of reply.matchAll(REGION)) {
    const file = draft.files.find(f => f.segments.some(s => s.id === id))
    const segment = file?.segments.find(s => s.id === id)
    if (!file || !segment || !may(id)) continue
    let text = block.replace(/^%%(>>> BEGIN|<<< END) .*\n?/gm, '')
    // lines a document has once, written again although they are around the region
    const around = file.segments.filter(s => s !== segment).map(s => s.text).join('')
    for (const once of ['\\documentclass', '\\begin{document}', '\\end{document}']) {
      if (around.includes(once)) text = text.split('\n').filter(l => !l.trim().startsWith(once)).join('\n')
    }
    /** @type {Array<[string, string]>} */
    let packages = []
    if (segment !== draft.root && /\.tex$/i.test(file.path) && !/\\documentclass/.test(text)) ({ text, packages } = takePackages(text))
    // the space around the region stays, so its neighbours stay apart
    const [, before, after] = /** @type {RegExpExecArray} */ (/^(\s*)[\s\S]*?(\s*)$/.exec(segment.text))
    segment.text = segment.text.trim() ? before + text.trim() + after : segment.text ? `${before}${text.trim()}\n` : apart(file, segment, text)
    segment.written = true
    if (/\.tex$/i.test(file.path)) {
      for (const library of missingTikzLibraries(segment.text, draft.files.map(contentOf).join('\n'))) onRoot(draft, t => addTikzLibrary(t, library))
      for (const [name, options] of [...packages, ...missingPackages(segment.text, draft.root?.text ?? '')]) onRoot(draft, t => addPackage(t, name, options))
    }
  }
}

/**
 * @param {{
 *   request: string, plan: import('./plan.js').Plan, draft: import('./draft.js').Draft,
 *   llm: {model: any, temperature?: number, abortSignal?: AbortSignal, generate?: any},
 *   record: (step: string, usage: any, output: object) => Promise<void>,
 *   build?: import('./checks.js').Build,
 * }} p
 */
export async function executePlan({ request, plan, draft, llm, record, build }) {
  const { generate = generateText, ...options } = llm
  const act = async actions => {
    for (const { name, args } of actions) await ACTIONS[name](draft, plan, ...args)
  }
  // a part is loaded when it is written: the document never loads a file that is not there
  const isLoad = a => a.name === 'load-part'
  await act(plan.actions.filter(a => !isLoad(a)))
  // a new document has no \documentclass until it is written: its settings follow then
  const late = draft.root ? [] : plan.actions.filter(a => ['load-package', 'set-class-option'].includes(a.name))

  /** One call for some of the orders. @param {string} step @param {import('./plan.js').Order[]} orders @param {{failures?: string[], worse?: string[]}} [repair] */
  const write = async (step, orders, { failures, worse } = {}) => {
    const prompt = writePrompt(request, draft, plan, orders, failures, worse)
    const started = Date.now()
    const reply = await generate({ ...options, system: SYSTEM, prompt, maxOutputTokens: 64_000 })
    const ids = new Set(orders.map(o => o.id))
    applyReply(reply.text ?? '', draft, id => ids.has(id) || mayWritePreamble(draft, orders, failures != null, id))
    await act(late)
    await act(plan.actions.filter(a => isLoad(a) && ids.has(a.args[0]) && draft.segments.some(s => s.id === a.args[0] && s.written)))
    await record(step, { ...reply.usage, latencyMs: Date.now() - started, trace: { system: SYSTEM, prompt, replies: [reply.text] } }, { orders: [...ids] })
    return await draft.save()
  }

  /** @type {Map<import('./schedule.js').Group, Promise<string[]>>} */
  const calls = new Map()
  for (const group of plan.groups) {
    const before = Promise.allSettled(group.after.map(g => calls.get(g)))
    calls.set(group, before.then(() => write('write', plan.orders.filter(o => group.ids.includes(o.id)))))
  }
  const results = await Promise.allSettled(calls.values())
  const failed = results.filter(r => r.status === 'rejected')
  // a call that failed leaves its regions to the repair, unless none worked
  if (failed.length && (failed.length === results.length || llm.abortSignal?.aborted)) throw failed[0].reason
  let unsaved = [...results.flatMap(r => (r.status === 'fulfilled' ? r.value : [])), ...(await draft.save())]

  /** @type {{failures: import('./checks.js').Failure[], checked: number, badness: number, snapshot: ReturnType<typeof draft.snapshot>}|undefined} */
  let best
  let worse = []
  let repairs = 0
  for (;;) {
    const verdict = await judge(draft, plan, build)
    const texts = verdict.failures.map(f => f.text)
    await record('check', {}, { failures: [...texts, ...unsaved], checked: verdict.checked, badness: verdict.badness })
    const stuck = best && String(best.failures.map(f => f.text)) === String(texts)
    if (!best || verdict.badness <= best.badness) {
      best = { ...verdict, snapshot: draft.snapshot() }
      worse = []
    } else {
      draft.restore(best.snapshot)
      worse = texts
    }
    if (!best.failures.length || unsaved.length || stuck || repairs === MAX_REPAIRS) break
    repairs++
    // a failure of no region in particular concerns them all
    const ids = new Set(best.failures.map(f => f.id))
    const orders = [...plan.orders, ...plan.done].filter(o => ids.has(null) || ids.has(o.id))
    unsaved = await write('repair', orders, { failures: best.failures.map(f => f.text), worse })
  }
  // the last repair may have been undone
  unsaved.push(...(await draft.save()))
  return { failures: [...new Set([...best.failures.map(f => f.text), ...unsaved])], checked: best.checked, repairs, groups: plan.groups.length }
}
