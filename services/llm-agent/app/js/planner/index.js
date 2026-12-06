// @ts-check

import { Draft } from './draft.js'
import { executePlan } from './execute.js'
import { makePlan } from './plan.js'

/**
 * The htn planner (doc/htn-llm-research.md), which replaces the agent loop for
 * agents with `features` in their registry entry. Read in this order:
 *
 *   plan.js      request → orders, features and tasks (one LLM call), fitted
 *                to the project
 *   features.js  what the system knows about building things, as data
 *   latex.hddl   which actions a task needs, depending on the project;
 *                htn.js decomposes with it, hddl.js reads it
 *   execute.js   actions in code → regions in one LLM call → check → repair
 *   checks.js    what is checked after every write
 *   draft.js     the project in memory, and how it is saved as tracked changes
 *
 * @param {{
 *   input: import('../types.js').AgentInput,
 *   ctx: import('../types.js').RunContext,
 *   features: number,
 *   llm: {model: any, temperature?: number, abortSignal?: AbortSignal, generate?: any},
 *   record: (step: string, usage: {inputTokens?: number, outputTokens?: number, latencyMs?: number, trace?: object}, output: object) => Promise<void>,
 *   build?: import('./checks.js').Build,
 * }} p  record: called after every LLM call, with its cost and outcome
 * @returns {Promise<string|null>} the reply to the user; null when no plan fits: the agent loop takes over
 */
export async function runPlanner({ input, ctx, features, llm, record, build }) {
  const draft = await Draft.load(ctx)
  const request = describeRequest(input, ctx)
  const plan = await makePlan({ request, draft, features, llm, record })
  if (!plan) return null
  const result = await executePlan({ request, plan, draft, llm, record, build })
  await record('summary', {}, { orders: plan.orders.length, actions: plan.actions.length, ...result })

  const done = draft.segments.filter(s => s.written).map(s => plan.orders.find(o => o.id === s.id)).filter(o => o != null)
  const code = plan.actions.filter(a => a.name !== 'write').map(a => `${a.name} ${a.args.filter(Boolean).join(' ')}`)
  return [
    `Changed ${done.length} region(s):`,
    ...done.map(o => `- ${o.path} ${o.anchor}: ${o.intent.split('\n')[0]}`),
    ...code.map(c => `- ${c}`),
    '',
    result.failures.length ? 'Still failing:' : `All ${result.checked} checks pass${result.repairs ? ` after ${result.repairs} repair(s)` : ''}.`,
    ...result.failures.map(f => `- ${f}`),
  ].join('\n')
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
  const turns = (input.chatHistory ?? []).filter(m => m.content?.trim()).slice(-6).map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${clip(m.content.trim())}`)
  const sel = input.selection
  const path = sel && ctx.context?.files?.find(f => 'docId' in f && f.docId === sel.docId)?.path
  return [
    turns.length && `Earlier in this conversation (context only; it is already done):\n${turns.join('\n')}\n\nCurrent request (do this):`,
    input.userMessage,
    path && `(The user selected ${path} lines ${(sel.fromLine ?? 0) + 1}-${(sel.toLine ?? 0) + 1}.)`,
  ]
    .filter(Boolean)
    .join('\n')
}
