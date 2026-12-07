// @ts-check

import { generateText, jsonSchema, tool } from 'ai'
import { z } from 'zod'
import { runAgentLoop } from '../agentLoop.js'
import { ContextManager } from '../context/ContextManager.js'
import { resolveAnchor } from '../latex/structure.js'
import { classOptions, hasEntry, hasPackage, takesEntry } from '../latex/ops.js'
import { buildTools } from '../tools/index.js'
import { contentOf } from './draft.js'
import { CHECKS } from './checks.js'
import { describeFeatures, expandFeatures } from './features.js'
import { decompose } from './htn.js'
import { extractJson } from './llmJson.js'
import { View } from './view.js'

/**
 * From a request to a plan: the planner LLM reads the project and submits
 * orders, features and tasks; code checks them against the project and
 * decomposes the tasks into actions. A plan that does not fit goes back with
 * the reason.
 *
 * @typedef {{id: string, path: string, anchor: string, intent: string, features: any[], checks: import('./checks.js').Check[], how: string[]}} Order
 * @typedef {{orders: Order[], checks: import('./checks.js').Check[], bibEntries: Record<string, string>, actions: import('./htn.js').Call[]}} Plan
 */

const Checks = z.array(z.object({ kind: z.string(), params: z.record(z.string(), z.any()).default({}) })).default([])

const PlanSchema = z.object({
  orders: z.array(
    z.object({
      id: z.string(),
      path: z.string(),
      anchor: z.string(),
      intent: z.string(),
      features: z.array(z.record(z.string(), z.any())).default([]),
      checks: Checks,
    })
  ).default([]),
  tasks: z.array(z.array(z.string()).min(1)).default([]),
  bibEntries: z.record(z.string(), z.string()).default({}),
  checks: Checks,
})

/** @param {number} features  how many features the planner knows */
export const planSystem = features => `You are the planner of a LaTeX editing system. From the user's request and a map of the project (files, sections, line numbers) you decide exactly what will change. An executor then writes every region you order in one pass, seeing the project, the request and your orders. Code does your tasks before that, and compiles and checks the result after it.

How you work:
- Read what the request is about before you plan. read_file returns the text and the ids of the paragraphs and environments in it. You can only order regions whose text you have read completely; empty regions and new files need no reading. Read only what you need, and when you know several places, read them in one step.
- Then call submit_plan. Only an accepted plan changes the project.
- When the request needs no change (a question, thanks), answer the user in plain text instead, and never say that you changed something.

Orders ("orders"), one per region whose text must be written:
- "id": "w1", "w2", ...; "path": the file's current path; "anchor": an id from the map or from read_file ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k"), or "new" for a file that does not exist yet.
- Use the smallest anchor that contains the change; never an anchor inside another order's region. Packages are loaded by code: order the preamble only for other settings.
- "intent": your decisions for that region, short and concrete: what to add, remove or change, where, and any content the request fixes (numbers, wording, keys, names). Say what the reader must see, not how it is built: no commands, environments or packages the request does not name, and no draft of the LaTeX or the prose. The executor writes it, and code tells it how to build each feature. For open requests ("improve", "add details") state what concretely to do. For a new document, state its structure and which request items go where.
- "features": when the request asks for something a feature below describes, name the feature with the slots the request fixes, and leave out the others (never guess one). Code loads its packages, which changes the whole document: in a document that exists, name no feature for an effect the user did not ask for.
- "checks": facts the request fixes about this region's new text: source_contains {text, absent?}, source_regex {pattern, flags?, absent?}, table_dims {rows, cols}, env_count {name, min?, max?, equals?}, paragraph_count {min?, max?, equals?}. Check what must be true however it is built, never which LaTeX command builds it, and never wording the user did not give. Something that must NOT appear sets "absent": true.

Features:
${describeFeatures(features)}

Tasks ("tasks"), done by code:
- ["use-package", "name", "options"]: load a package no feature brings (options may be left out). Common packages the new text needs are also loaded automatically.
- ["use-class-option", "twoside"]: pass an option to \\documentclass.
- ["rename-file", "old.tex", "new.tex"]: rename and update every reference to it.
- ["remove-file", "old.tex"]: delete a file; also order the places that refer to it.

"bibEntries" {"key": "entry"}: entries code adds to a bibliography the project ALREADY has (BibTeX for a .bib file, \\bibitem for a thebibliography). When it has none, the bibliography is part of your orders: a thebibliography at the end of the body, unless the request asks for BibTeX, a .bib file, a bibliography package or a citation or bibliography style; then an order with anchor "new" for the .bib file, and its commands in the other orders.

Project-level "checks" (the whole project and the PDF), also only for facts the request fixes: package_loaded {name}, pdf_page_count {min?, max?, equals?}, pdf_text_on_page {text, page?, parity?: "odd"|"even"}, pdf_font {family}, pdf_text_position {text, position: top|middle|bottom, page?}, pdf_no_issue {issue} with issue one of image_overflow, stranded_heading, lines_before_heading, float_after_reference, missing_file, empty_page. PDF text only as it is written literally in the source (a title, wording the user gave), never what LaTeX generates (numbering such as "Appendix A", page numbers). That the project compiles, fits the page width and has no undefined references is always checked.

submit_plan takes {"orders": [{"id": "w1", "path": "main.tex", "anchor": "...", "intent": "...", "features": [{"kind": "...", ...}], "checks": [{"kind": "...", "params": {}}]}], "tasks": [], "bibEntries": {}, "checks": []}`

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
 * }} p
 * @returns {Promise<{plan: Plan, reply?: undefined} | {plan?: undefined, reply: string} | null>} null: neither, within the steps it has
 */
export async function makePlan({ request, selection, draft, features, toolNames, llm, recordStep }) {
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
  tools.submit_plan = tool({
    description: 'Submit the plan. The result says whether it was accepted; if not, correct it and submit it again.',
    // validated below, so that the planner is told what is wrong
    inputSchema: jsonSchema(/** @type {any} */ (z.toJSONSchema(PlanSchema, { io: 'input' }))),
    execute: async raw => {
      if (plan) return 'A plan was already accepted.'
      const parsed = PlanSchema.safeParse(raw)
      if (!parsed.success) return `Rejected: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}.`
      const fitted = fitPlan(parsed.data, draft, view)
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
 * @returns {{plan: Plan, error?: undefined} | {plan?: undefined, error: string}}
 */
export function fitPlan(raw, draft, view) {
  const placed = raw.orders.map(o => {
    const file = draft.file(o.path)
    const at = file ? resolveAnchor(contentOf(file), o.anchor === 'new' ? 'file' : o.anchor) : null
    return { order: { ...o, how: [] }, file, isNew: !file && ['new', 'file'].includes(o.anchor), at, from: at?.from ?? -1, to: at?.to ?? -1 }
  })
  const lost = placed.filter(p => p.from === -1 && !p.isNew)
  if (lost.length) return { error: `these anchors do not exist: ${lost.map(p => `${p.order.path} ${p.order.anchor}`).join(', ')} (use only ids from the map or read_file, or "new" for a new file)` }
  const unread = placed.filter(p => p.at && view.hides(p.order.path, p.at))
  if (unread.length) return { error: `read these regions first: ${unread.map(p => `${p.order.path} ${p.order.anchor} (lines ${p.at?.fromLine}-${p.at?.toLine})`).join(', ')}` }

  // an order inside another one's region becomes part of it
  const regions = []
  for (const p of placed.sort((a, b) => b.to - b.from - (a.to - a.from))) {
    const outer = regions.find(r => r.order.path === p.order.path && r.from <= p.from && p.to <= r.to)
    if (outer) {
      outer.order.intent += `\nAlso, in its part ${p.order.anchor}: ${p.order.intent}`
      outer.order.features.push(...p.order.features)
      outer.order.checks.push(...p.order.checks)
    } else regions.push(p)
  }
  const orders = regions.map(r => r.order)

  const expanded = orders.map(o => expandFeatures(o.features))
  orders.forEach((o, i) => {
    o.how = expanded[i].how
    // the lines every document has once are kept by code (execute.js)
    o.checks = o.checks.filter(c => CHECKS[c.kind] && !/documentclass|(begin|end)\W+document|"document"/.test(JSON.stringify(c.params)))
  })
  const tasks = [
    ...expanded.flatMap(e => e.tasks),
    ...raw.tasks.map(([name, ...args]) => ({ name, args: name === 'use-package' ? [args[0], args[1] ?? ''] : args })),
    ...Object.keys(raw.bibEntries).map(key => ({ name: 'add-entry', args: [key] })),
    ...orders.map(o => ({ name: 'edit', args: [o.id] })),
  ]
  const result = decompose(tasks, projectFacts(draft, raw.bibEntries))
  if (!result.actions) return { error: result.error }
  if (!result.actions.length) return { error: 'it changes nothing: what it asks for is already there. If that is right, tell the user' }

  for (const file of draft.files) {
    const own = regions.filter(r => r.file === file).map(r => ({ id: r.order.id, from: r.from, to: r.to }))
    // a repair may also change the preamble, when no order has it
    const preamble = resolveAnchor(contentOf(file), 'preamble')
    if (preamble && !own.some(r => r.from < preamble.to)) own.push({ id: `preamble:${file.path}`, from: preamble.from, to: preamble.to })
    draft.cut(file, own)
  }
  for (const r of regions) if (r.isNew) draft.addFile(r.order.path, r.order.id)
  return { plan: { orders, checks: raw.checks, bibEntries: raw.bibEntries, actions: result.actions } }
}

/**
 * The predicates of latex.hddl, on the project.
 * @param {import('./draft.js').Draft} draft
 * @param {Record<string, string>} entries
 * @returns {Record<string, (...args: string[]) => boolean>}
 */
const projectFacts = (draft, entries) => ({
  'file-exists': path => (draft.ctx.context?.files ?? []).some(f => f.path === path),
  'package-loaded': (name, options) => hasPackage(draft.root?.text ?? '', name, options),
  'class-option': option => classOptions(draft.root?.text ?? '').includes(option),
  'bib-has': key => draft.segments.some(s => hasEntry(s.text, key)),
  'bib-takes': key => draft.files.some(f => takesEntry(f.path, contentOf(f), entries[key])),
  written: () => false,
})
