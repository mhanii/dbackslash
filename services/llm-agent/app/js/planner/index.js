// @ts-check

import { Draft } from './draft.js'
import { executePlan } from './execute.js'
import { Planner, isEmptyDocument, wholeFilePlan } from './plan.js'

/**
 * The htn planner (doc/htn-llm-research.md), which replaces the agent loop for
 * agents with `features` in their registry entry. Read in this order:
 *
 *   plan.js      request → orders, features and tasks, fitted to the project;
 *                the planner LLM reads what it needs with tools
 *   view.js      what it sees of the project: a map, then what it reads
 *   features.js  what the system knows about building things, as data
 *   latex.hddl   which actions a task needs, depending on the project;
 *                htn.js decomposes with it, hddl.js reads it
 *   diagnose.js  what is wrong with the project, for the tasks fix-errors and fit
 *   execute.js   the loop: decompose → actions → compile → test the facts → decompose again
 *   actions.js   the actions that code does
 *   writer.js    the agents that write regions; context.js is what they see,
 *                schedule.js who writes what, turns.js who waits for whom
 *   checks.js    the facts about regions, tested on the result
 *   agent.js     an LLM with tools and a conversation: the planner and the writers
 *   draft.js     the project in memory, and how it is saved as tracked changes
 *
 * @param {{
 *   input: import('../types.js').AgentInput,
 *   ctx: import('../types.js').RunContext,
 *   features: number,
 *   toolNames: string[],
 *   writers: import('./writer.js').Writing,
 *   llm: {model: any, temperature?: number, abortSignal: AbortSignal, generate?: any},
 *   recordStep: import('../agentLoop.js').RecordStep,
 *   record: (step: string, usage: {inputTokens?: number, outputTokens?: number, latencyMs?: number, trace?: object}, output: object) => Promise<void>,
 *   build?: import('./checks.js').Build,
 *   replyByCode?: boolean,
 *   noPlanner?: boolean,
 *   soloWhenEmpty?: boolean,
 * }} p  toolNames: what the planner may read with; writers: how its writers work; replyByCode: code writes the reply when nothing is left for the planner; recordStep: for its calls; and those of the writers; record: what code finds after each compile
 * @returns {Promise<string|null>} the reply to the user; null when there is no plan and no answer: the agent loop takes over
 */
export async function runPlanner({ input, ctx, features, toolNames, writers, llm, recordStep, record, build, replyByCode, noPlanner, soloWhenEmpty }) {
  const request = describeRequest(input, ctx)
  // one writer for the whole root file, and code: without a planner, or for a document with no text
  // yet, where there is nothing outside the request to keep (planner/plan.js isEmptyDocument). A
  // document too long for one answer is not written so: then the planner divides it into parts
  const newPlanner = () => new Planner({ ctx, features, toolNames, image: writers.image, llm, recordStep, compile: build?.compile })
  let first = await Draft.load(ctx)
  if (noPlanner || (soloWhenEmpty && isEmptyDocument(first))) {
    const fitted = wholeFilePlan(request, first)
    if (fitted.plan) {
      const result = await executePlan({ request, plan: fitted.plan, draft: first, writers, llm, recordStep, record, build, review: true })
      await record('summary', {}, { orders: 1, actions: fitted.plan.actions.length, ...result })
      const written = first.segments.some(s => s.id === 'w1' && s.written)
      if (noPlanner || (written && replyByCode)) return summarize(fitted.plan, result)
      first = await Draft.load(ctx, first)
      // the user is answered by the planner, which knows how
      if (written) {
        const reply = await newPlanner().next(first, view => describeWritten(request, result, view), false)
        return reply?.reply ?? summarize(fitted.plan, result)
      }
    } else if (noPlanner) return null
  }
  const planner = newPlanner()
  let draft = first
  let next = await planner.next(draft, view => describeStart(request, selectedLines(input, ctx), view))
  /** @type {{plan: import('./plan.js').Plan, result: Awaited<ReturnType<typeof executePlan>>}|undefined} */
  let last
  for (let plans = 1; next?.plan; plans++) {
    const { plan } = next
    const result = await executePlan({ request, plan, draft, writers, llm, recordStep, record, build })
    await record('summary', {}, { orders: plan.orders.length, actions: plan.actions.length, ...result })
    last = { plan, result }
    // the planner is needed again only for what is open, and only while it may plan
    if (replyByCode && ((!result.failures.length && !result.notes.length) || plans === MAX_PLANS)) return summarize(plan, result)
    draft = await Draft.load(ctx, draft)
    next = await planner.next(draft, view => describeResult(result, view, plans < MAX_PLANS), plans < MAX_PLANS)
  }
  return next?.reply ?? (last ? summarize(last.plan, last.result) : null)
}

/** Plans for one request: the first, and those for what it did not achieve. */
const MAX_PLANS = 3

/** @param {string} request @param {ReturnType<typeof selectedLines>} selection @param {import('./view.js').View} view */
function describeStart(request, selection, view) {
  const selected = selection && view.show(selection.path, selection.fromLine, selection.toLine)
  return [`User request:\n${request}`, `Project map:\n${view.map()}`, selected && `Selected text, ${selection.path}:\n${selected}`].filter(Boolean).join('\n\n')
}

const list = items => items.map(i => `- ${i}`).join('\n')

/** What the planner is told of a new document that one writer wrote. @param {string} request @param {Awaited<ReturnType<typeof executePlan>>} result @param {import('./view.js').View} view */
function describeWritten(request, { failures, notes, pages }, view) {
  return [
    `User request:\n${request}`,
    `One writer wrote the document for it, without a plan, and ${pages ? `the project compiled (${pages} pages)` : 'the project did not compile'}.${failures.length ? ` This is not right, and the writer could not fix it:\n${list(failures)}` : ''}`,
    notes.length && `Notes of the writer:\n${list(notes)}`,
    `Project map:\n${view.map()}`,
    'Answer the user now: read only what you need to say what the document has.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** What the planner is told about its plan. @param {Awaited<ReturnType<typeof executePlan>>} result @param {import('./view.js').View} view @param {boolean} mayPlan */
function describeResult({ failures, notes, pages }, view, mayPlan) {
  const open = mayPlan && (failures.length > 0 || notes.length > 0)
  return [
    `Your plan was carried out, and ${pages ? `the project compiled (${pages} pages)` : 'the project did not compile'}. ${failures.length ? `This is not right, and the writers could not fix it:\n${list(failures)}` : 'The result has everything the plan says: every fact was tested.'}`,
    notes.length && `Notes of the writers:\n${list(notes)}`,
    open && `Project map, as it is now:\n${view.map()}`,
    open ? 'Submit a plan for what is not right, if that can solve it; otherwise answer the user.' : 'Answer the user now, from your plan and this result: together they say what changed, so read and check nothing more.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The answer when the planner gives none. @param {import('./plan.js').Plan} plan @param {Awaited<ReturnType<typeof executePlan>>} result */
const summarize = (plan, { failures }) =>
  [
    `Changed:\n${list([...plan.orders.map(o => `${o.path} ${o.anchor}: ${o.goes ? 'deleted' : o.intent.split('\n')[0]}`), ...plan.actions.filter(a => a.name !== 'write').map(a => [a.name, ...a.args].join(' ').trim())])}`,
    failures.length && `Still failing:\n${list(failures)}`,
  ]
    .filter(Boolean)
    .join('\n\n')

/**
 * The request with what it refers to: a follow-up ("yes, do that") means
 * nothing without the turns before it, "this paragraph" without the selection.
 *
 * @param {import('../types.js').AgentInput} input
 * @param {import('../types.js').RunContext} ctx
 */
export function describeRequest(input, ctx) {
  const clip = t => (t.length > 1500 ? `${t.slice(0, 1500)} […]` : t)
  // everything the user said, because an instruction ("never invent results") stays valid; of the replies only the last ones
  const history = (input.chatHistory ?? []).filter(m => m.content?.trim())
  const turns = history.filter((m, i) => m.role !== 'assistant' || i >= history.length - 6).map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${clip(m.content.trim())}`)
  const sel = selectedLines(input, ctx)
  return [
    turns.length && `Earlier in this conversation (these requests are already done, but what the user said about how to work, or never to do, still holds):\n${turns.join('\n')}\n\nCurrent request (do this):`,
    input.userMessage,
    sel && `(The user selected ${sel.path} lines ${sel.fromLine}-${sel.toLine}.)`,
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Where the selection is, with 1-based lines.
 * @param {import('../types.js').AgentInput} input
 * @param {import('../types.js').RunContext} ctx
 */
function selectedLines({ selection }, ctx) {
  const path = selection && ctx.context?.files?.find(f => 'docId' in f && f.docId === selection.docId)?.path
  return path ? { path, fromLine: (selection.fromLine ?? 0) + 1, toLine: (selection.toLine ?? 0) + 1 } : null
}
