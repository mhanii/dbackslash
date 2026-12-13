// @ts-check

import { jsonSchema, tool } from 'ai'
import { z } from 'zod'
import { maskComments, resolveAnchor } from '../latex/structure.js'
import { classOptions, entryKind, graphicsFolders, hasBibliography, hasEntry, hasPackage, lacksLabel, loadedBibFiles, loadsFile, renameReferences, stem, takesItem } from '../latex/ops.js'
import { compileAndCheck } from '../tools/compile_and_check.js'
import { buildTools } from '../tools/index.js'
import { Agent, searchEverywhere } from './agent.js'
import { contentOf, textsOf } from './draft.js'
import { isKnown, regionFacts } from './checks.js'
import { diagnose } from './diagnose.js'
import { FEATURES, describeFeatures, expandFeatures } from './features.js'
import { solve } from './htn.js'
import { groupWrites, sortWrites } from './schedule.js'
import { View } from './view.js'

/**
 * From a request to a plan: the planner LLM reads the project and submits
 * orders, features and tasks; code checks them against the project and
 * decomposes the tasks into actions. A plan that does not fit goes back with
 * the reason.
 *
 * @typedef {{id: string, path: string, anchor: string, intent: string, features: any[], checks: import('./checks.js').Check[], keep: string[], delete: string[], change: boolean, goes: boolean, how: string[], deps: Dep[], pages: number, items: string[]}} Order
 *   keep, delete: text of the region; change: it may not stay as it was; goes: all of it is deleted, by code; items: what it covers of the request
 * @typedef {{read: string, why: string, order?: string, text?: string}} Dep  the order whose new text it needs, or text that does not change
 * @typedef {{orders: Order[], groups: import('./schedule.js').Group[], tasks: import('./htn.js').Call[], ordering: Array<[number, number]>, actions: import('./htn.js').Call[], failures: import('./checks.js').Failure[], problem: string, steps: string[], checks: import('./checks.js').Check[], bibEntries: Record<string, string>}} Plan
 *   groups: the orders as they are written, one writer each; tasks, ordering: the network; actions: what it needs on the project as it is; failures: the facts that do not hold yet;
 *   problem: the network and those facts in HDDL, which the actions were solved from; steps: the actions as the problem names them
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
      keep: z.array(z.string()).default([]),
      delete: z.array(z.string()).default([]),
      deps: z.array(z.object({ read: z.string(), why: z.string().default('') })).default([]),
      pages: z.number().default(0),
    })
  ).default([]),
  tasks: z.array(z.array(z.string()).min(1)).default([]),
  bibEntries: z.record(z.string(), z.string()).default({}),
  checks: Checks,
})

/*
 * What submit_plan takes, as a strict JSON Schema: the provider makes the
 * model's call fit it, so a plan is never rejected for its shape. Strict mode
 * allows no optional field and no object with free keys, so every field is
 * there (null or empty when unused), a feature's slots are a list of
 * {name, value}, and bibEntries a list of {key, entry}; fromWire turns it into
 * the plan the code reads.
 */
const string = { type: 'string' }
const integer = { type: 'integer' }
const boolean = { type: 'boolean' }
const orNull = s => ({ anyOf: [s, { type: 'null' }] })
const oneOf = (...values) => ({ type: 'string', enum: values })
const list = items => ({ type: 'array', items })
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const count = { min: orNull(integer), max: orNull(integer), equals: orNull(integer) }

/** The params of the checks a plan may name, on a region's new text and on the project. */
const REGION_CHECKS = {
  source_contains: { text: string, absent: orNull(boolean) },
  source_regex: { pattern: string, flags: orNull(string), absent: orNull(boolean) },
  table_dims: { rows: orNull(integer), cols: orNull(integer) },
  column_widths: { ratios: list({ type: 'number' }) },
  env_count: { name: string, ...count },
  paragraph_count: count,
  pdf_spans: count,
}
const PROJECT_CHECKS = {
  package_loaded: { name: string },
  pdf_page_count: count,
  pdf_text_on_page: { text: string, page: orNull(integer), parity: orNull(oneOf('odd', 'even')) },
  pdf_font: { family: string },
  pdf_text_position: { text: string, position: oneOf('top', 'middle', 'bottom'), page: orNull(integer) },
  pdf_no_issue: { issue: oneOf('image_overflow', 'stranded_heading', 'lines_before_heading', 'missing_file', 'empty_page'), page: orNull(integer) },
}
const checks = kinds => list({ anyOf: Object.entries(kinds).map(([kind, params]) => object({ kind: oneOf(kind), params: object(params) })) })

/** @param {number} features  how many features the planner knows */
export const planWire = features => {
  const kinds = FEATURES.slice(0, features).map(f => f.kind)
  return object({
    // first, so that it is written before the orders
    items: list(object({ item: string, by: list(string) })),
    orders: list(
      object({
        id: string,
        path: string,
        anchor: string,
        intent: string,
        features: list(object({ kind: kinds.length ? oneOf(...kinds) : string, slots: list(object({ name: string, value: { anyOf: [string, { type: 'number' }, boolean] } })) })),
        checks: checks(REGION_CHECKS),
        keep: list(string),
        delete: list(string),
        deps: list(object({ read: string, why: string })),
        pages: { type: 'number' },
      })
    ),
    tasks: list(list(string)),
    bibEntries: list(object({ key: string, entry: string })),
    checks: checks(PROJECT_CHECKS),
  })
}

/** A check's params without the ones left out (null). */
const fromWireChecks = (/** @type {any[]} */ cs = []) => cs.map(c => ({ kind: c.kind, params: Object.fromEntries(Object.entries(c.params ?? {}).filter(([, v]) => v != null)) }))

/** The plan submit_plan received, as the code reads it. @param {any} w */
export const fromWire = w => ({
  ...w,
  orders: w.orders?.map(o => ({ ...o, features: o.features?.map(f => ({ kind: f.kind, ...Object.fromEntries((f.slots ?? []).map(s => [s.name, s.value])) })), checks: fromWireChecks(o.checks) })),
  bibEntries: Object.fromEntries((w.bibEntries ?? []).map(e => [e.key, e.entry])),
  checks: fromWireChecks(w.checks),
})

/** @param {number} features  how many features the planner knows @param {string} [image]  the only image file, in a project without any */
export const planSystem = (features, image) => `You are the planner of a LaTeX editing system. From the user's request and a map of the project (every file with its lines and characters, its sections, line numbers) you decide exactly what will change. Writers then write the regions you order, several at the same time. Each sees the request, its orders, the text around its regions, the preamble and the names of all labels and citation keys, and can look up the rest. Code does your tasks before that, compiles the result and tests whether the plan was followed; what is not right goes back to whoever can fix it. At the end you get the result.

How you work:
- Read what the request is about before you plan. read_file returns the text and the ids of the paragraphs and environments in it. You can only order regions whose text you have read completely; empty regions and new files need no reading. Read only what you need, and when you know several places, read them in one step.
- Then split the request into its items, decide which order or task covers each one, and call submit_plan. Only an accepted plan changes the project.
- When the request needs no change (a question, thanks), answer the user in plain text instead, and never say that you changed something.
- After your plan was carried out you are told what the result is. If something the user asked for is missing or wrong and another plan can solve it, submit one for that alone; the ids and lines are new then, so read again. Otherwise answer the user.

The answer to the user: plain text, in the language of their current request, two or three sentences on what changed and where, in their terms (chapter and table titles, never ids like "par:7" or "w1", nor the names of checks), with the answer to any question they asked. Say only what is in the result. Say what is still not right, what you could not do, and what you had to assume.

Items ("items"), everything the request asks for: [{"item": "footnotes in both tables", "by": ["w1", "w2"]}]. One per thing that can be done or forgotten, in the user's words and complete: keep "each", "both", "all", numbers, and what something must refer to. "by" has the ids of the orders that cover it, or the name of a task ("add-part"), "bibEntries" or "checks". The writer of an order gets its items word for word, so the intent need not repeat them, and may not narrow them.

Orders ("orders"), one per region whose text must be written:
- "id": "w1", "w2", ...; "path": the file's current path; "anchor": an id from the map or from read_file ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k"), or "new" for a file that does not exist yet. "after:<id>" ("after:sec:2", "after:par:4", "after:body" for the end of the document) is the empty place right after that region: use it to add something new between what is there; the writer then writes only the new text.
- Use the smallest anchor that contains the change; never an anchor inside another order's region. Packages are loaded by code: order the preamble only for other settings. What holds for the whole document (the style of headings, captions or page headers) is set once, there, so that the text uses the normal commands.
- "intent": your decisions for that region, concrete: what to add, remove or change, where, and any content the request fixes (numbers, wording, keys, names). Say what the reader must see, not how it is built: no commands, environments or packages the request does not name, and no draft of the LaTeX or the prose. The writer writes it, and code tells it how to build each feature. For open requests ("improve", "add details") state what concretely to do. For a new document, state its structure and which items go where. Do not decide in one order what another one will write: that is a dep.
- "features": when the request asks for something a feature below describes, name the feature ("kind") with the slots the request fixes, as {"name": "rows", "value": 5}, and leave out the others (never guess one). A feature does two things, nothing else: code loads the packages and class options of the feature and of each slot named, and the writer of the order is told the LaTeX way to build each slot. It writes nothing and checks nothing: what the text must say (colours, numbers, wording) goes in the intent, what must be verified in "checks". The use-package task only loads a package too: when the request asks to use a package for something, the intent of the order that writes that something says to build it with that package. Loading packages changes the whole document: in a document that already has text of its own, name no feature for an effect the user did not ask for. When you write a new or empty one, name every feature its text will have.
- "checks": facts the request fixes about this region's new text: source_contains {text, absent?}, source_regex {pattern, flags?, absent?}, table_dims {rows, cols} (only where the request sets or changes the size of a table: a table's size is next to it in the regions read_file lists), column_widths {ratios} (relative widths the request asks for, e.g. [1, 1.5, 1]), env_count {name, min?, max?, equals?}, paragraph_count {min?, max?, equals?}, pdf_spans {min?, max?, equals?} (the pages the region is printed on: a table that must run over several pages is {min: 2}). Check what must be true however it is built, never which LaTeX command builds it, and never wording the user did not give. Something that must NOT appear sets "absent": true.
- "keep": ids (inside this region, or the region itself) whose text must stay word for word; code tests it. Name them whenever the region has text that the request does not change.
- "delete": ids (the same) whose text must be gone; code tests that too. When a whole region goes and nothing replaces it, delete its own anchor and leave the intent empty (""): code then removes it, without a writer.
- "deps": what the writer must have read to write this region and does not see: [{"read": "main.tex sec:2", "why": "the results it summarises"}], a region (file and anchor), or the id of another order whose NEW text it needs; then it is written after that one. Ask this for every order: does its text discuss, summarise, compare, count or name something that another order writes? Then that order is a dep (a discussion of a table needs the order with the table; an abstract or conclusion needs the sections it sums up). An order that needs nothing has no deps and is written at once. What \\ref in the region points to is added by code. A label needs no dep: put its key in the intent of both the order that creates it and the one that refers to it. Orders cannot need each other.
- "pages": about how many pages the region's text will have when it is written, for its new text and what it keeps. Code gives one writer as many orders as one answer holds, about 10 pages, starting with those that need each other.

Features:
${describeFeatures(features)}

Tasks ("tasks"), done by code:
- ["add-part", "w1", "main.tex", "after:sec:3"]: the new file that order w1 writes becomes part of the document: code loads it in main.tex, at that place. Do not order that place yourself. Several parts at the same place are loaded in the order of the tasks.
- ["fix-errors"]: for a project that does not compile. Code compiles it, finds the region of every error, loads a missing package itself and orders the rest. You need not compile, read or order anything for it.
- ["fit", "main.tex", "sec:3"]: for tables, images or slides already in the project that stick out or do not fit; use it instead of an order for them. What is written is always made to fit, so never ask it for new text. Code measures what is too big in that region ("body" for everything), scales an image itself and orders the rest. You need not read or order anything for it.
- ["use-package", "name", "options"]: load a package no feature brings (options may be left out). Common packages the new text needs are also loaded automatically.
- ["use-class-option", "twoside"]: pass an option to \\documentclass.
- ["rename-file", "old.tex", "new.tex"]: rename and update every reference to it.
- ["remove-file", "old.tex"]: delete a file; also order the places that refer to it.

"bibEntries" [{"key": "...", "entry": "..."}]: entries code adds to the project's bibliography: BibTeX for a .bib file, \\bibitem for a thebibliography. When a document has none, code sets one up at its end: \\bibitem entries, or BibTeX if the request asks for that or a .bib file. Only when the request asks for a bibliography package or a citation or bibliography style, or the document is new, the bibliography is part of your orders instead: an order with anchor "new" for a .bib file, and its commands in the other orders.

Project-level "checks" (the whole project and the PDF), also only for facts the request fixes: package_loaded {name}, pdf_page_count {min?, max?, equals?}, pdf_text_on_page {text, page?, parity?: "odd"|"even"}, pdf_font {family}, pdf_text_position {text, position: top|middle|bottom, page?}, pdf_no_issue {issue} with issue one of image_overflow, stranded_heading, lines_before_heading, missing_file, empty_page. PDF text only as it is written literally in the source (a title, wording the user gave), never what LaTeX generates (numbering such as "Appendix A", page numbers). That the project compiles, fits the page width and has no undefined references is always checked.${image ? `\n\nThe project has no image files: every image the request asks for is the image file ${image}, which writers use for each of them.` : ''}`

/** LLM calls to reach a plan or an answer. */
const MAX_STEPS = 15

/**
 * The planner LLM. It remembers its conversation, so after a plan was carried
 * out it can make another one, or tell the user how it went.
 */
export class Planner {
  /**
   * @param {{
   *   ctx: import('../types.js').RunContext,
   *   features: number,
   *   toolNames: string[],
   *   image?: string,
   *   llm: import('./agent.js').Llm,
   *   recordStep: import('../agentLoop.js').RecordStep,
   *   compile?: import('./checks.js').Build['compile'],
   * }} p
   */
  constructor({ ctx, features, toolNames, image, llm, recordStep, compile = compileAndCheck }) {
    this.ctx = ctx
    this.toolNames = toolNames
    this.features = features
    this.compile = compile
    this.signal = llm.abortSignal
    this.agent = new Agent({ name: 'plan', system: planSystem(features, image), ctx, llm, recordStep })
  }

  /**
   * It reads the project with tools until it submits a plan that fits, answers
   * the user, or asks them something.
   * @param {import('./draft.js').Draft} draft
   * @param {(view: View) => string} message
   * @param {boolean} mayPlan
   * @returns {Promise<{plan: Plan, reply?: undefined} | {plan?: undefined, reply: string} | null>} null: neither, within the steps it has
   */
  async next(draft, message, mayPlan = true) {
    const { ctx } = this
    const view = new View(draft)
    /** @type {Plan|undefined} */
    let plan
    const tools = searchEverywhere(buildTools(ctx, this.toolNames))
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
    tools.submit_plan = tool({
      description: 'Submit the plan. The result says whether it was accepted; if not, correct it and submit it again.',
      inputSchema: jsonSchema(/** @type {any} */ (planWire(this.features))),
      strict: true,
      execute: async raw => {
        if (!mayPlan) return 'Rejected: there are no more plans for this request. Answer the user.'
        if (plan) return 'A plan was already accepted.'
        // a provider without strict mode may send another shape: it is then told what is wrong
        let parsed
        try {
          parsed = PlanSchema.safeParse(fromWire(raw))
        } catch {
          return 'Rejected: the plan does not have the shape of submit_plan.'
        }
        if (!parsed.success) return `Rejected: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}.`
        const measured = t => ['fix-errors', 'fit'].includes(t[0])
        const asked = parsed.data.tasks.filter(measured)
        const found = asked.length ? await diagnose(asked, draft, this.compile, this.signal) : undefined
        if (found?.error != null) return `Rejected: ${found.error}.`
        const fitted = fitPlan({ ...parsed.data, tasks: parsed.data.tasks.filter(t => !measured(t)) }, draft, view, found)
        if (!fitted.plan) return `Rejected: ${fitted.error}.`
        plan = fitted.plan
        return 'Accepted.'
      },
    })
    const text = await this.agent.say(message(view), { tools, maxSteps: MAX_STEPS, shouldStop: () => plan != null || ctx.pendingQuestion != null })
    // first: a plan submitted next to a question must wait for the answer
    if (ctx.pendingQuestion) return { reply: ctx.pendingQuestion.text }
    if (plan) return { plan }
    return text ? { reply: text } : null
  }
}

/**
 * The plan of an agent without a planner (`planner: false`): one order for the
 * whole root file, whose only item is the request. The rest is the same: the
 * decomposition, the writer, code's actions and the checks.
 * @param {string} request
 * @param {import('./draft.js').Draft} draft
 */
export function wholeFilePlan(request, draft) {
  const view = new View(draft)
  const path = draft.files.find(f => /^[^%\n]*\\documentclass/m.test(contentOf(f)))?.path
  if (!path || view.show(path) == null) return { error: 'the project has no root file to write' }
  return fitPlan(PlanSchema.parse({ items: [{ item: request, by: ['w1'] }], orders: [{ id: 'w1', path, anchor: 'file', intent: 'Write the document the request asks for.' }] }), draft, view)
}

/**
 * A project of one source file whose document has no text yet: a new document.
 * @param {import('./draft.js').Draft} draft
 */
export function isEmptyDocument(draft) {
  const tex = draft.files.filter(f => /\.tex$/i.test(f.path))
  const body = tex.length === 1 && /\\begin\{document\}([\s\S]*)\\end\{document\}/.exec(maskComments(contentOf(tex[0])))
  return !!body && !body[1].trim()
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
export function fitPlan(raw, draft, view, found = { orders: [], failures: [] }) {
  const covers = new Set([...raw.orders.map(o => o.id), ...raw.tasks.map(t => t[0]), ...(found.orders.length ? ['fix-errors', 'fit'] : []), 'bibEntries', 'checks'])
  if (raw.orders.length && !raw.items.length) return { error: '"items" is empty: list everything the request asks for, and the order or task that covers it' }
  const open = raw.items.filter(i => !i.by.some(b => covers.has(b)))
  if (open.length) return { error: `nothing covers these items: ${open.map(i => `"${i.item}"`).join(', ')}. Add them to an order ("by" has ids of orders, or names of tasks)` }
  // code inserts entries as they are: one cut short (a quote that ended its JSON string) breaks the bibliography
  const cut = Object.entries(raw.bibEntries).find(([, entry]) => !closes(entry))
  if (cut) return { error: `the entry of ${cut[0]} is cut off, its braces do not close: "${cut[1].slice(-40)}". Write a letter with an accent as itself (ä), or with the quote escaped for JSON` }
  const unlabelled = Object.keys(raw.bibEntries).filter(key => lacksLabel(draft.root?.text ?? '', raw.bibEntries[key]))
  if (unlabelled.length) return { error: `natbib cites by author and year here, so these entries need a label, \\bibitem[Author(Year)]{key} ...: ${unlabelled.join(', ')}` }
  const placed = [...raw.orders, ...found.orders].map(o => {
    const file = draft.file(o.path)
    const at = file ? resolvePlace(contentOf(file), o.anchor === 'new' ? 'file' : o.anchor) : null
    const isNew = !file && ['new', 'file'].includes(o.anchor)
    const items = raw.items.filter(i => i.by.includes(o.id)).map(i => i.item)
    const text = file && at ? contentOf(file).slice(at.from, at.to) : ''
    /** the text of ids inside the region; one that is elsewhere is null */
    const textOf = id => {
      const part = file && at && resolveAnchor(contentOf(file), id)
      return part && at.from <= part.from && part.to <= at.to ? contentOf(file).slice(part.from, part.to) : null
    }
    const isFound = found.orders.some(f => f.id === o.id)
    const goes = !!text.trim() && o.delete.includes(o.anchor) && !o.intent.trim() && !o.features.length
    // where nothing is replaced, there is nothing to keep
    const unknown = [...o.delete, ...(text.trim() ? o.keep : [])].filter(id => textOf(id) == null)
    return { unknown, order: { ...o, keep: o.keep.flatMap(id => textOf(id) ?? []), delete: o.delete.flatMap(id => textOf(id) ?? []), change: !isFound, goes, how: [], items }, file, isNew, at, from: at?.from ?? -1, to: at?.to ?? -1 }
  })
  const lost = placed.filter(p => p.from === -1 && !p.isNew)
  if (lost.length) return { error: `these anchors do not exist: ${lost.map(p => `${p.order.path} ${p.order.anchor}`).join(', ')} (use only ids from the map or read_file, or "new" for a new file)` }
  const outside = placed.find(p => p.unknown.length)
  if (outside) return { error: `${outside.order.id} keeps or deletes ${outside.unknown.join(', ')}, which is not in its region ${outside.order.anchor}: use ids inside it, or order that text itself` }
  const unread = placed.filter(p => p.at && !found.orders.some(o => o.id === p.order.id) && view.hides(p.order.path, p.at))
  if (unread.length) return { error: `read these regions first: ${unread.map(p => `${p.order.path} ${p.order.anchor} (lines ${p.at?.fromLine}-${p.at?.toLine})`).join(', ')}` }

  // a new file cannot load itself: named as the file that loads it, it is loaded in the main document
  const main = draft.files.find(f => f.segments.includes(draft.root))?.path
  raw.tasks = raw.tasks.map(t => (t[0] === 'add-part' && main && t[2] === placed.find(p => p.order.id === t[1])?.order.path ? [t[0], t[1], main, ...t.slice(3)] : t))
  /** @type {Array<{id: string, path: string, from: number, to: number}>} where code loads the new files */
  const loads = []
  for (const [, id, path, anchor] of raw.tasks.filter(t => t[0] === 'add-part')) {
    const part = placed.find(p => p.order.id === id)
    const file = draft.file(path)
    const at = file && anchor?.startsWith('after:') ? resolvePlace(contentOf(file), anchor) : null
    if (!part) return { error: `add-part ${id}: there is no order "${id}"; name the order that writes the new file` }
    if (part.order.path === path) return { error: `add-part ${id}: ${path} is the new file itself; name the file that loads it` }
    if (placed.find(p => p.order.path === part.order.path) !== part) return { error: `add-part ${id}: another order also writes ${part.order.path}; one order writes a new file` }
    if (!at) return { error: `add-part ${id}: ${path} ${anchor} is not a place in the project (use "after:<id>" with an id from the map or read_file; a file that is new too loads its parts in its own order)` }
    if (draft.segments.some(s => loadsFile(s.text, part.order.path))) continue
    const outer = placed.find(p => p.order.path === path && p.from < at.from && at.from < p.to)
    // a writer rewrites that text, so it must write the line as well
    if (outer) {
      outer.order.intent += `\nLoad the new file at ${anchor} with \\input{${stem(part.order.path)}}.`
      outer.order.checks.push({ kind: 'loads_file', params: { path: part.order.path } })
    } else loads.push({ id: `load:${id}`, path, from: at.from, to: at.to })
  }

  // an order inside another one's region becomes part of it
  const inside = (p, r) => (p.from < p.to ? r.from <= p.from && p.to <= r.to : (r.from < p.from && p.from < r.to) || (r.from === p.from && r.to === p.to))
  const regions = []
  /** @type {Map<string, string>} the order that took in another one */
  const homes = new Map()
  for (const p of [...placed].sort((a, b) => b.to - b.from - (a.to - a.from))) {
    const outer = regions.find(r => r.order.path === p.order.path && inside(p, r))
    if (outer) {
      outer.order.intent += `\nAlso, in its part ${p.order.anchor}: ${p.order.goes ? 'delete it' : p.order.intent}`
      outer.order.goes = false
      outer.order.change ||= p.order.change
      outer.order.keep.push(...p.order.keep)
      outer.order.delete.push(...p.order.delete)
      outer.order.features.push(...p.order.features)
      outer.order.checks.push(...p.order.checks)
      outer.order.deps.push(...p.order.deps)
      outer.order.pages += p.order.pages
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
  const own = raw.tasks.map(([name, ...args]) => ({ name, args: name === 'use-package' ? [args[0], args[1] ?? ''] : args }))
  const code = [
    ...expanded.flatMap(e => e.tasks),
    ...own.filter(t => t.name !== 'add-part'),
    ...Object.keys(raw.bibEntries).map(key => ({ name: 'add-entry', args: [key, entryKind(raw.bibEntries[key])] })),
  ]
  // the network: code first, then the regions, each after those it needs. This
  // is one of the total orders it allows, and the decomposition needs no other.
  // Every region also has to compile and fit: a task that needs nothing is done
  const tasks = [
    ...code,
    ...orders.flatMap(({ id }) => [
      own.find(t => t.name === 'add-part' && loads.some(l => l.id === `load:${id}`) && t.args[0] === id) ?? { name: 'edit', args: [id] },
      { name: 'fix-error', args: [id] },
      { name: 'fit-region', args: [id] },
    ]),
  ]
  const failures = [
    ...found.failures.map(f => ({ ...f, id: homes.get(f.id ?? '') ?? f.id })),
    ...orders.filter(o => o.change).map(o => ({ fact: 'changed', id: o.id, text: `${o.id}: ${o.intent}` })),
    ...orders.filter(o => o.delete.length).map(o => ({ fact: 'deleted', id: o.id, text: `${o.id}: ${o.intent}` })),
  ]
  const region = t => orders.find(o => o.id === t.args[0])
  /** @type {Array<[number, number]>} */
  const ordering = tasks.flatMap((t, j) => tasks.slice(0, j).flatMap((s, i) => {
    const first = i < code.length ? j >= code.length || i === j - 1 : region(s) === region(t) || after(/** @type {Order} */ (region(t))).includes(s.args[0])
    return first ? [/** @type {[number, number]} */ ([i, j])] : []
  }))
  const facts = { ...projectFacts(draft, orders), ...regionFacts(failures, orders) }
  const result = solve(tasks, ordering, facts)
  if (!result.actions) return { error: result.error }
  if (!result.actions.length) return { error: 'it changes nothing: what it asks for is already there. If that is right, tell the user' }

  for (const file of draft.files) {
    const own = regions.filter(r => r.file === file).map(r => ({ id: r.order.id, from: r.from, to: r.to }))
    own.push(...loads.filter(l => l.path === file.path))
    // a writer may have to change the preamble, when no order has it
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
  const groups = groupWrites(toWrite.map(o => ({ id: o.id, after: after(o), pages: o.pages, size: size(o) })))
  return { plan: { orders, groups, tasks, ordering, actions: result.actions, failures, problem: result.problem, steps: result.steps, checks: raw.checks.filter(isKnown), bibEntries: raw.bibEntries } }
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
 * The predicates of latex.hddl about the whole project.
 * @param {import('./draft.js').Draft} draft
 * @param {Order[]} orders
 * @returns {Record<string, (...args: string[]) => boolean>}
 */
export const projectFacts = (draft, orders) => ({
  'file-exists': path => (draft.ctx.context?.files ?? []).some(f => f.path === path),
  'package-loaded': (name, options) => hasPackage(draft.root?.text ?? '', name, options),
  'class-option': option => classOptions(draft.root?.text ?? '').includes(option),
  'bib-has': key => [...textsOf(draft).filter(f => !f.path.endsWith('.bib')), ...loadedBibFiles(textsOf(draft))].some(f => hasEntry(f.text, key)),
  'bib-takes': kind => (kind === 'bibtex' ? loadedBibFiles(textsOf(draft)).length > 0 : draft.files.some(f => takesItem(contentOf(f)))),
  'has-bibliography': () => orders.some(o => o.path.endsWith('.bib')) || draft.segments.some(s => hasBibliography(s.text)),
  'has-document': () => draft.segments.some(s => maskComments(s.text).includes('\\end{document}')),
  'refers-to': path => {
    const folders = graphicsFolders(textsOf(draft).map(f => f.text).join('\n'))
    return draft.segments.some(s => renameReferences(s.text, path, 'renamed/', folders) !== s.text)
  },
  'part-loaded': id => draft.segments.some(s => loadsFile(s.text, orders.find(o => o.id === id)?.path ?? '')),
})

/** Do the braces of a bibliography entry close? Escaped braces (\{) do not count. @param {string} entry */
function closes(entry) {
  let depth = 0
  for (const m of entry.matchAll(/\\.|[{}]/g)) {
    if (m[0] === '{') depth++
    else if (m[0] === '}' && --depth < 0) return false
  }
  return depth === 0
}
