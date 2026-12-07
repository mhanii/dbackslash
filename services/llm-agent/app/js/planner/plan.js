// @ts-check

import { generateText, jsonSchema, tool } from 'ai'
import { z } from 'zod'
import { runAgentLoop } from '../agentLoop.js'
import { ContextManager } from '../context/ContextManager.js'
import { maskComments, resolveAnchor } from '../latex/structure.js'
import { classOptions, entryKind, hasBibliography, hasEntry, hasPackage, loadsFile, stem, takesEntry } from '../latex/ops.js'
import { compileAndCheck } from '../tools/compile_and_check.js'
import { buildTools } from '../tools/index.js'
import { contentOf } from './draft.js'
import { isKnown, whenAllowed } from './checks.js'
import { diagnose } from './diagnose.js'
import { describeFeatures, expandFeatures } from './features.js'
import { latexDomain, writeProblem } from './hddl.js'
import { decompose } from './htn.js'
import { extractJson } from './llmJson.js'
import { groupWrites, sortWrites } from './schedule.js'
import { View } from './view.js'

/**
 * From a request to a plan: the planner LLM reads the project and submits
 * orders, features and tasks; code checks them against the project and
 * decomposes the tasks into actions. A plan that does not fit goes back with
 * the reason.
 *
 * @typedef {{id: string, path: string, anchor: string, intent: string, features: any[], checks: import('./checks.js').Check[], how: string[], deps: Dep[], solo: boolean, items: string[]}} Order  items: what it covers of the request
 * @typedef {{read: string, why: string, order?: string, text?: string}} Dep  the order whose new text it needs, or text that does not change
 * @typedef {{reply: string, orders: Order[], done: Order[], groups: import('./schedule.js').Group[], problem: string, checks: import('./checks.js').Check[], bibEntries: Record<string, string>, actions: import('./htn.js').Call[], packages: Record<string, Array<[string, string]>>}} Plan
 *   reply: what the user is told; done: the orders code did, which only a repair writes; groups: the orders as they are written, one LLM call each; problem: the task network in HDDL; packages: the ones missing in a region (diagnose.js)
 */

const Checks = z.array(z.object({ kind: z.string(), params: z.record(z.string(), z.any()).default({}) })).default([])

const PlanSchema = z.object({
  // first, so that it is written before the orders
  items: z.array(z.object({ item: z.string(), by: z.array(z.string()).default([]) })).default([]),
  orders: z.array(
    z.object({
      id: z.string(),
      path: z.string(),
      anchor: z.string(),
      intent: z.string(),
      features: z.array(z.record(z.string(), z.any())).default([]),
      checks: Checks,
      deps: z.array(z.object({ read: z.string(), why: z.string().default('') })).default([]),
      solo: z.boolean().default(false),
    })
  ).default([]),
  tasks: z.array(z.array(z.string()).min(1)).default([]),
  bibEntries: z.record(z.string(), z.string()).default({}),
  checks: Checks,
  reply: z.string().default(''),
})

/** @param {number} features  how many features the planner knows */
export const planSystem = features => `You are the planner of a LaTeX editing system. From the user's request and a map of the project (files, sections, line numbers) you decide exactly what will change. Executors then write the regions you order, several at the same time. Each sees the request, its orders, the preamble, the text around its regions and the names of all labels and citation keys, but not the rest of the project, nor what the others are writing. Code does your tasks before that, and compiles and checks the result after it.

How you work:
- Read what the request is about before you plan. read_file returns the text and the ids of the paragraphs and environments in it. You can only order regions whose text you have read completely; empty regions and new files need no reading. Read only what you need, and when you know several places, read them in one step.
- Then split the request into its items, decide which order or task covers each one, and call submit_plan. Only an accepted plan changes the project.
- When the request needs no change (a question, thanks), answer the user in plain text instead, and never say that you changed something.

Items ("items"), everything the request asks for: [{"item": "footnotes in both tables", "by": ["w1", "w2"]}]. One per thing that can be done or forgotten, in the user's words and complete: keep "each", "both", "all", numbers, and what something must refer to. "by" has the ids of the orders that cover it, or the name of a task ("add-part"), "bibEntries" or "checks". The executor of an order gets its items word for word, so the intent need not repeat them, and may not narrow them.

Orders ("orders"), one per region whose text must be written:
- "id": "w1", "w2", ...; "path": the file's current path; "anchor": an id from the map or from read_file ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k"), or "new" for a file that does not exist yet. "after:<id>" ("after:sec:2", "after:par:4", "after:body" for the end of the document) is the empty place right after that region: use it to add something new between what is there; the executor then writes only the new text.
- Use the smallest anchor that contains the change; never an anchor inside another order's region. Packages are loaded by code: order the preamble only for other settings. What holds for the whole document (the style of headings, captions or page headers) is set once, there, so that the text uses the normal commands.
- "intent": your decisions for that region, short and concrete: what to add, remove or change, where, and any content the request fixes (numbers, wording, keys, names). Say what the reader must see, not how it is built: no commands, environments or packages the request does not name, and no draft of the LaTeX or the prose. The executor writes it, and code tells it how to build each feature. For open requests ("improve", "add details") state what concretely to do. For a new document, state its structure and which items go where. Do not decide in one order what another one will write: that is a dep.
- "features": when the request asks for something a feature below describes, name the feature with the slots the request fixes, and leave out the others (never guess one). Code loads its packages, which changes the whole document: in a document that already has text of its own, name no feature for an effect the user did not ask for. When you write a new or empty one, name every feature its text will have.
- "checks": facts the request fixes about this region's new text: source_contains {text, absent?}, source_regex {pattern, flags?, absent?}, table_dims {rows, cols}, env_count {name, min?, max?, equals?}, paragraph_count {min?, max?, equals?}. Check what must be true however it is built, never which LaTeX command builds it, and never wording the user did not give. Something that must NOT appear sets "absent": true.
- "deps": what the executor must have read to write this region and does not see: [{"read": "main.tex sec:2", "why": "the results it summarises"}], a region (file and anchor), or the id of another order whose NEW text it needs; then it is written after that one. Ask this for every order: does its text discuss, summarise, compare, count or name something that another order writes? Then that order is a dep (a discussion of a table needs the order with the table; an abstract or conclusion needs the sections it sums up). An order that needs nothing has no deps and is written at once. What \\ref in the region points to is added by code. A label needs no dep: put its key in the intent of both the order that creates it and the one that refers to it. Orders cannot need each other.
- "solo": true for a long piece of text, such as a chapter or several pages, which then gets an executor of its own. A new .tex file always does.

Features:
${describeFeatures(features)}

Tasks ("tasks"), done by code:
- ["add-part", "w1", "main.tex", "after:sec:3"]: the new file that order w1 writes becomes part of the document: code loads it in main.tex, at that place. Do not order that place yourself. Several parts at the same place are loaded in the order of the tasks.
- ["fix-errors"]: for a project that does not compile. Code compiles it, finds the region of every error, loads a missing package itself and orders the rest. You need not compile, read or order anything for it.
- ["fit", "main.tex", "sec:3"]: for tables, images or slides that stick out or do not fit; use it instead of an order for them. Code measures what is too big in that region ("body" for everything), scales an image itself and orders the rest. You need not read or order anything for it.
- ["use-package", "name", "options"]: load a package no feature brings (options may be left out). Common packages the new text needs are also loaded automatically.
- ["use-class-option", "twoside"]: pass an option to \\documentclass.
- ["rename-file", "old.tex", "new.tex"]: rename and update every reference to it.
- ["remove-file", "old.tex"]: delete a file; also order the places that refer to it.

"bibEntries" {"key": "entry"}: entries code adds to the project's bibliography: BibTeX for a .bib file, \\bibitem for a thebibliography. When a document has none, code sets one up at its end: \\bibitem entries, or BibTeX if the request asks for that or a .bib file. Only when the request asks for a bibliography package or a citation or bibliography style, or the document is new, the bibliography is part of your orders instead: an order with anchor "new" for a .bib file, and its commands in the other orders.

Project-level "checks" (the whole project and the PDF), also only for facts the request fixes: package_loaded {name}, pdf_page_count {min?, max?, equals?}, pdf_text_on_page {text, page?, parity?: "odd"|"even"}, pdf_font {family}, pdf_text_position {text, position: top|middle|bottom, page?}, pdf_no_issue {issue} with issue one of image_overflow, stranded_heading, lines_before_heading, float_after_reference, missing_file, empty_page. PDF text only as it is written literally in the source (a title, wording the user gave), never what LaTeX generates (numbering such as "Appendix A", page numbers). That the project compiles, fits the page width and has no undefined references is always checked.

"reply": what the user reads when it is done: two or three sentences in the language of their message on what changed and where, in their terms (chapter and table titles, never ids like "par:7" or "w1"), with the answer to any question they asked. Say what you could not do or had to assume. Code adds what still fails.

submit_plan takes {"items": [{"item": "...", "by": ["w1"]}], "orders": [{"id": "w1", "path": "main.tex", "anchor": "...", "intent": "...", "features": [{"kind": "...", ...}], "checks": [{"kind": "...", "params": {}}], "deps": [], "solo": false}], "tasks": [], "bibEntries": {}, "checks": [], "reply": "..."}`

/** LLM calls to reach a plan or an answer. */
const MAX_STEPS = 15

/**
 * The planner reads the project with tools until it submits a plan that fits,
 * answers the user, or asks them something.
 *
 * @param {{
 *   request: string,
 *   selection: {path: string, fromLine: number, toLine: number}|null,
 *   draft: import('./draft.js').Draft,
 *   features: number,
 *   toolNames: string[],
 *   llm: {model: any, temperature?: number, abortSignal: AbortSignal, generate?: any},
 *   recordStep: import('../agentLoop.js').RecordStep,
 *   compile?: import('./checks.js').Build['compile'],
 * }} p
 * @returns {Promise<{plan: Plan, reply?: undefined} | {plan?: undefined, reply: string} | null>} null: neither, within the steps it has
 */
export async function makePlan({ request, selection, draft, features, toolNames, llm, recordStep, compile = compileAndCheck }) {
  const view = new View(draft)
  const { ctx } = draft
  /** @type {Plan|undefined} */
  let plan
  const tools = buildTools(ctx, toolNames)
  const read = tools.read_file
  tools.read_file = {
    ...read,
    execute: async (input, options) => {
      const text = view.show(input.path, input.fromLine, input.toLine)
      // not in the draft: another kind of file, or a mistake the tool explains
      if (text == null) return await read.execute(input, options)
      await ctx.onToolEvent?.({ toolCallId: options?.toolCallId, toolName: 'read_file', status: 'completed', input })
      return text
    },
  }
  const compileTool = tools.compile_and_check
  if (compileTool) tools.compile_and_check = { ...compileTool, execute: (input, options) => whenAllowed(() => compileTool.execute(input, options)) }
  tools.submit_plan = tool({
    description: 'Submit the plan. The result says whether it was accepted; if not, correct it and submit it again.',
    // validated below, so that the planner is told what is wrong
    inputSchema: jsonSchema(/** @type {any} */ (z.toJSONSchema(PlanSchema, { io: 'input' }))),
    execute: async raw => {
      if (plan) return 'A plan was already accepted.'
      const parsed = PlanSchema.safeParse(raw)
      if (!parsed.success) return `Rejected: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}.`
      const measured = t => ['fix-errors', 'fit'].includes(t[0])
      const asked = parsed.data.tasks.filter(measured)
      const found = asked.length ? await diagnose(asked, draft, compile) : undefined
      if (found?.error != null) return `Rejected: ${found.error}.`
      const fitted = fitPlan({ ...parsed.data, tasks: parsed.data.tasks.filter(t => !measured(t)) }, draft, view, found)
      if (!fitted.plan) return `Rejected: ${fitted.error}.`
      plan = fitted.plan
      return 'Accepted.'
    },
  })

  const selected = selection && view.show(selection.path, selection.fromLine, selection.toLine)
  const cm = new ContextManager({
    runId: ctx.runId,
    projectId: ctx.projectId,
    // the steps of the run hold every message
    store: { appendContextItem: async () => {}, markContextItemReplaced: async () => {} },
  })
  await cm.add({ kind: 'system_prompt', role: 'system', source: { kind: 'agent', ref: 'planner' }, content: planSystem(features), addedBy: 'planner' })
  await cm.add({
    kind: 'user_message',
    role: 'user',
    source: { kind: 'user', ref: ctx.userId },
    content: [
      `User request:\n${request}`,
      `Project map:\n${view.map()}`,
      selected && `Selected text, ${selection.path}:\n${selected}`,
    ].filter(Boolean).join('\n\n'),
    addedBy: 'planner',
  })

  const { model, temperature, abortSignal, generate = generateText } = llm
  let answered = false
  const text = await runAgentLoop({
    cm,
    agentName: 'planner',
    model,
    tools,
    temperature,
    maxSteps: MAX_STEPS,
    signal: abortSignal,
    generate: options => generate({ ...options, maxOutputTokens: 64_000, experimental_repairToolCall: repairToolCall }),
    recordStep: async step => {
      // text next to a tool call is a remark, not the answer
      answered = !(/** @type {any} */ (step.output).toolCalls.length)
      await recordStep({ ...step, name: 'planner.plan' })
    },
    shouldStop: () => plan != null || ctx.pendingQuestion != null,
  })
  // first: a plan submitted next to a question must wait for the answer
  if (ctx.pendingQuestion) return { reply: ctx.pendingQuestion.text }
  if (plan) return { plan }
  return answered && text ? { reply: text } : null
}

/** LaTeX in the arguments of a call often has backslashes that are not valid JSON. */
async function repairToolCall({ toolCall }) {
  const input = extractJson(toolCall.input)
  return input && { ...toolCall, input: JSON.stringify(input) }
}

/**
 * Check a plan against the project, cut its regions into the draft, and
 * decompose its tasks.
 *
 * @param {z.infer<typeof PlanSchema>} raw
 * @param {import('./draft.js').Draft} draft
 * @param {View} view  what the planner has read
 * @param {import('./diagnose.js').Diagnosis} [found]  by code, for the plan's fix-errors and fit
 * @returns {{plan: Plan, error?: undefined} | {plan?: undefined, error: string}}
 */
export function fitPlan(raw, draft, view, found = { tasks: [], orders: [], facts: {}, packages: {} }) {
  const covers = new Set([...raw.orders.map(o => o.id), ...raw.tasks.map(t => t[0]), ...(found.tasks.length ? ['fix-errors', 'fit'] : []), 'bibEntries', 'checks'])
  if (raw.orders.length && !raw.items.length) return { error: '"items" is empty: list everything the request asks for, and the order or task that covers it' }
  const open = raw.items.filter(i => !i.by.some(b => covers.has(b)))
  if (open.length) return { error: `nothing covers these items: ${open.map(i => `"${i.item}"`).join(', ')}. Add them to an order ("by" has ids of orders, or names of tasks)` }
  const placed = [...raw.orders, ...found.orders].map(o => {
    const file = draft.file(o.path)
    const at = file ? resolvePlace(contentOf(file), o.anchor === 'new' ? 'file' : o.anchor) : null
    const isNew = !file && ['new', 'file'].includes(o.anchor)
    const items = raw.items.filter(i => i.by.includes(o.id)).map(i => i.item)
    return { order: { ...o, how: [], items, solo: o.solo || (isNew && /\.tex$/i.test(o.path)) }, file, isNew, at, from: at?.from ?? -1, to: at?.to ?? -1 }
  })
  const lost = placed.filter(p => p.from === -1 && !p.isNew)
  if (lost.length) return { error: `these anchors do not exist: ${lost.map(p => `${p.order.path} ${p.order.anchor}`).join(', ')} (use only ids from the map or read_file, or "new" for a new file)` }
  const unread = placed.filter(p => p.at && !found.orders.some(o => o.id === p.order.id) && view.hides(p.order.path, p.at))
  if (unread.length) return { error: `read these regions first: ${unread.map(p => `${p.order.path} ${p.order.anchor} (lines ${p.at?.fromLine}-${p.at?.toLine})`).join(', ')}` }

  /** @type {Array<{id: string, path: string, from: number, to: number}>} where code loads the new files */
  const loads = []
  for (const [, id, path, anchor] of raw.tasks.filter(t => t[0] === 'add-part')) {
    const part = placed.find(p => p.order.id === id)
    const file = draft.file(path)
    const at = file && anchor?.startsWith('after:') ? resolvePlace(contentOf(file), anchor) : null
    if (!part || part.order.path === path || placed.find(p => p.order.path === part.order.path) !== part) return { error: `add-part ${id}: "${id}" must be the one order that writes the new file` }
    if (!at) return { error: `add-part ${id}: ${path} ${anchor} is not a place in the project (use "after:<id>" with an id from the map or read_file; a file that is new too loads its parts in its own order)` }
    if (draft.segments.some(s => loadsFile(s.text, part.order.path))) continue
    const outer = placed.find(p => p.order.path === path && p.from < at.from && at.from < p.to)
    // the executor rewrites that text, so it must write the line as well
    if (outer) outer.order.intent += `\nLoad the new file at ${anchor} with \\input{${stem(part.order.path)}}.`
    else loads.push({ id: `load:${id}`, path, from: at.from, to: at.to })
  }

  // an order inside another one's region becomes part of it
  const inside = (p, r) => (p.from < p.to ? r.from <= p.from && p.to <= r.to : (r.from < p.from && p.from < r.to) || (r.from === p.from && r.to === p.to))
  const regions = []
  const merged = new Set()
  /** @type {Map<string, string>} the order that took in another one */
  const homes = new Map()
  for (const p of [...placed].sort((a, b) => b.to - b.from - (a.to - a.from))) {
    const outer = regions.find(r => r.order.path === p.order.path && inside(p, r))
    if (outer) {
      merged.add(outer.order.id)
      outer.order.intent += `\nAlso, in its part ${p.order.anchor}: ${p.order.intent}`
      outer.order.features.push(...p.order.features)
      outer.order.checks.push(...p.order.checks)
      outer.order.deps.push(...p.order.deps)
      outer.order.solo ||= p.order.solo
      outer.order.items = [...new Set([...outer.order.items, ...p.order.items])]
      homes.set(p.order.id, outer.order.id)
    } else regions.push(p)
  }
  regions.sort((a, b) => placed.indexOf(a) - placed.indexOf(b))
  const linked = linkDeps(regions, homes, draft)
  if (linked.error != null) return linked
  const { orders, after } = linked

  const expanded = orders.map(o => expandFeatures(o.features))
  orders.forEach((o, i) => {
    o.how = expanded[i].how
    // the lines every document has once are kept by code (execute.js)
    o.checks = o.checks.filter(c => isKnown(c) && !/documentclass|(begin|end)\W+document|"document"/.test(JSON.stringify(c.params)))
  })
  // a region that took in another order is written, whatever was found in it
  const byMethod = id => orders.some(o => o.id === id) && found.orders.some(o => o.id === id) && !merged.has(id)
  const own = raw.tasks.map(([name, ...args]) => ({ name, args: name === 'use-package' ? [args[0], args[1] ?? ''] : args }))
  const code = [
    ...expanded.flatMap(e => e.tasks),
    ...own.filter(t => t.name !== 'add-part'),
    ...Object.keys(raw.bibEntries).map(key => ({ name: 'add-entry', args: [key, entryKind(raw.bibEntries[key])] })),
  ]
  const writes = [
    ...own.filter(t => t.name === 'add-part'),
    ...found.tasks.filter(([, id]) => byMethod(id)).map(([name, id]) => ({ name, args: [id] })),
    ...orders.filter(o => !byMethod(o.id)).map(o => ({ name: 'edit', args: [o.id] })),
  ]
  // the network: code first, then the writes, each after those it needs. This
  // is one of the total orders it allows, and the decomposition needs no other
  const at = t => orders.findIndex(o => o.id === t.args[0])
  const tasks = [...code, ...writes.sort((a, b) => at(a) - at(b))]
  const facts = { ...projectFacts(draft, orders), ...found.facts }
  const result = decompose(tasks, facts)
  if (!result.actions) return { error: result.error }
  if (!result.actions.length) return { error: 'it changes nothing: what it asks for is already there. If that is right, tell the user' }

  for (const file of draft.files) {
    const own = regions.filter(r => r.file === file).map(r => ({ id: r.order.id, from: r.from, to: r.to }))
    own.push(...loads.filter(l => l.path === file.path))
    // a repair may also change the preamble, when no order has it
    const preamble = resolveAnchor(contentOf(file), 'preamble')
    if (preamble && !own.some(r => r.from < preamble.to)) own.push({ id: `preamble:${file.path}`, from: preamble.from, to: preamble.to })
    draft.cut(file, own)
  }
  for (const r of regions) if (r.isNew) draft.addFile(r.order.path, r.order.id)
  // code may have done what an order was for
  const written = new Set(result.actions.filter(a => a.name === 'write').map(a => a.args[0]))
  const toWrite = orders.filter(o => written.has(o.id))
  /** @param {Order} o */
  const size = o => (draft.segments.find(s => s.id === o.id)?.text.length ?? 0) + o.deps.reduce((n, d) => n + (d.text?.length ?? 0), 0)
  const groups = groupWrites(toWrite.map(o => ({ id: o.id, after: after(o), solo: o.solo, size: size(o) })))
  /** @type {Array<[number, number]>} */
  const ordering = tasks.flatMap((t, j) => tasks.slice(0, j).flatMap((s, i) => (i < code.length ? (j >= code.length || i === j - 1) : orders[at(t)] && after(orders[at(t)]).includes(s.args[0])) ? [[i, j]] : []))
  const problem = writeProblem(latexDomain(), tasks, ordering, facts)
  return { plan: { reply: raw.reply.trim(), orders: toWrite, done: orders.filter(o => !written.has(o.id)), groups, problem, checks: raw.checks.filter(isKnown), bibEntries: raw.bibEntries, actions: result.actions, packages: found.packages } }
}

/**
 * Find what the orders need: another order's new text, or text of the project
 * that stays as it is. Orders come after the ones they need.
 * @param {Array<{order: any, from: number, to: number}>} regions
 * @param {Map<string, string>} homes
 * @param {import('./draft.js').Draft} draft
 * @returns {{orders: Order[], after: (o: Order) => string[], error?: undefined} | {error: string}}
 */
function linkDeps(regions, homes, draft) {
  for (const { order } of regions) {
    /** @type {Dep[]} */
    const deps = []
    for (const dep of order.deps) {
      const id = homes.get(dep.read) ?? dep.read
      if (regions.some(r => r.order.id === id)) {
        if (id !== order.id) deps.push({ ...dep, order: id })
        continue
      }
      const [, path, anchor] = /^(.*\S)\s+(\S+)$/.exec(dep.read) ?? []
      const file = draft.file(path)
      const at = file && resolveAnchor(contentOf(file), anchor)
      if (!at) return { error: `${order.id} needs "${dep.read}", which is neither an order nor a region ("main.tex sec:2")` }
      const others = regions.filter(r => r.order !== order && r.order.path === path && r.from < at.to && at.from < r.to)
      for (const r of others) deps.push({ ...dep, read: `${dep.read} (new text of ${r.order.id})`, order: r.order.id })
      // what an order does not rewrite completely is needed as it is, too
      if (!others.some(r => r.from <= at.from && at.to <= r.to)) deps.push({ ...dep, text: contentOf(file).slice(at.from, at.to) })
    }
    order.deps = deps
  }
  // the text uses what the preamble defines: both are written together, or the preamble first
  const preambles = regions.filter(r => r.order.anchor === 'preamble')
  for (const p of preambles) {
    p.order.solo = false
    for (const r of regions) if (r.order.anchor === 'body' && r.order.path === p.order.path) r.order.solo = false
  }
  const after = o => [...new Set([...o.deps.flatMap(d => d.order ?? []), ...preambles.filter(p => p.order !== o && !p.order.deps.some(d => d.order)).map(p => p.order.id)])]
  const { sorted, circle } = sortWrites(regions.map(r => ({ id: r.order.id, after: after(r.order), order: r.order })))
  if (!sorted) return { error: `these orders need each other: ${circle.join(' needs ')}. Leave out one of the deps, and put what they share in both intents` }
  return { orders: sorted.map(w => w.order), after }
}

/**
 * An anchor, or the empty place after one ("after:<id>"), at the start of a line where there is one.
 * @param {string} content
 * @param {string} anchor
 */
function resolvePlace(content, anchor) {
  if (!anchor.startsWith('after:')) return resolveAnchor(content, anchor)
  const id = anchor.slice('after:'.length)
  // nothing can follow \end{document}
  const at = (id === 'file' ? resolveAnchor(content, 'body') : null) ?? resolveAnchor(content, id)
  if (!at) return null
  const to = content[at.to] === '\n' ? at.to + 1 : at.to
  return { ...at, from: to, to }
}

/**
 * The predicates of latex.hddl, on the project.
 * @param {import('./draft.js').Draft} draft
 * @param {Order[]} orders
 * @returns {Record<string, (...args: string[]) => boolean>}
 */
const projectFacts = (draft, orders) => ({
  'file-exists': path => (draft.ctx.context?.files ?? []).some(f => f.path === path),
  'package-loaded': (name, options) => hasPackage(draft.root?.text ?? '', name, options),
  'class-option': option => classOptions(draft.root?.text ?? '').includes(option),
  'bib-has': key => draft.segments.some(s => hasEntry(s.text, key)),
  'bib-takes': kind => draft.files.some(f => takesEntry(f.path, contentOf(f), kind)),
  'has-bibliography': () => [...draft.files, ...orders].some(f => f.path.endsWith('.bib')) || draft.segments.some(s => hasBibliography(s.text)),
  'has-document': () => draft.segments.some(s => maskComments(s.text).includes('\\end{document}')),
  written: () => false,
  'part-loaded': id => draft.segments.some(s => loadsFile(s.text, orders.find(o => o.id === id)?.path ?? '')),
})
