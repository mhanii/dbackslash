// @ts-check

import { Draft } from './draft.js'
import { executePlan } from './execute.js'
import { makePlan } from './plan.js'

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
 *   execute.js   actions in code → regions in one LLM call, if any → check → repair
 *   checks.js    what is checked after every write
 *   draft.js     the project in memory, and how it is saved as tracked changes
 *
 * @param {{
 *   input: import('../types.js').AgentInput,
 *   ctx: import('../types.js').RunContext,
 *   features: number,
 *   toolNames: string[],
 *   llm: {model: any, temperature?: number, abortSignal: AbortSignal, generate?: any},
 *   recordStep: import('../agentLoop.js').RecordStep,
 *   record: (step: string, usage: {inputTokens?: number, outputTokens?: number, latencyMs?: number, trace?: object}, output: object) => Promise<void>,
 *   build?: import('./checks.js').Build,
 * }} p  toolNames: what the planner may read with; recordStep: for its calls; record: for the calls after it, with their cost and outcome
 * @returns {Promise<string|null>} the reply to the user; null when there is no plan and no answer: the agent loop takes over
 */
export async function runPlanner({ input, ctx, features, toolNames, llm, recordStep, record, build }) {
  const draft = await Draft.load(ctx)
  const request = describeRequest(input, ctx)
  const planned = await makePlan({ request, selection: selectedLines(input, ctx), draft, features, toolNames, llm, recordStep, compile: build?.compile })
  if (!planned?.plan) return planned?.reply ?? null
  const { plan } = planned
  const result = await executePlan({ request, plan, draft, llm, record, build })
  await record('summary', {}, { orders: plan.orders.length, actions: plan.actions.length, ...result })

  const done = draft.segments.filter(s => s.written).map(s => plan.orders.find(o => o.id === s.id)).filter(o => o != null)
  const code = plan.actions.filter(a => a.name !== 'write').map(a => `${a.name} ${a.args.filter(Boolean).join(' ')}`)
  return [
    plan.reply || `Changed ${done.length} region(s):`,
    ...(plan.reply ? [] : [...done.map(o => `- ${o.path} ${o.anchor}: ${o.intent.split('\n')[0]}`), ...code.map(c => `- ${c}`)]),
    '',
    result.failures.length ? 'Still failing:' : plan.reply ? '' : `All ${result.checked} checks pass${result.repairs ? ` after ${result.repairs} repair(s)` : ''}.`,
    ...result.failures.map(f => `- ${f}`),
  ].join('\n').trim()
}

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
