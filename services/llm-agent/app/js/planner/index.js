// @ts-check

import { applyFeatures } from './features.js'
import { describeRegions, emptyScope, fetchDocContent, grantRegion, scopeGuard } from '../tools/scope.js'
import { arbitrateScope, planScope, renderAnchors } from './scoper.js'
import { extractRequirements } from '../requirements/extract.js'
import { leaves } from '../requirements/schema.js'
import { resolveConflicts } from '../requirements/conflicts.js'
import { runChecks } from '../requirements/checkers.js'
import { buildCheckEnv } from '../requirements/env.js'
import { bindOrders, executePlan, planOrders } from './orders.js'
import { STRATEGIES } from './strategies.js'
import { prepareAgendaRun } from './agenda.js'

/**
 * Glue between the planner and the agent loop (AgentManager.run), see
 * doc/htn-llm-research.md. An agent opts in with `planner` in its registry
 * entry; each mode switches on independent pieces so they can be measured
 * separately:
 *   scoped  plan-scoped tools (allowed regions, tool grant, request_scope)
 *   req     requirement tree with hard, symbolically checked leaves
 *   orders  work orders (planner/orders.js): the planner writes what to do
 *           in each region plus its checks, a one-call executor rewrites
 *           the regions, checks and repairs run without the agent loop.
 *   htn     work orders inside an HTN task network (planner/htn.js):
 *           decomposition with preconditions, deterministic primitives and
 *           symbolic repair. See planner/strategies.js for the difference.
 * Both fall back to scoped + req when the plan does not fit.
 */
export const PLANNER_MODES = {
  scoped: { scope: true, requirements: false },
  req: { scope: false, requirements: true },
  orders: { scope: true, requirements: true, strategy: STRATEGIES.orders },
  htn: { scope: true, requirements: true, strategy: STRATEGIES.htn },
  // htn with the planner writing the preamble itself (planner/strategies.js)
  hybrid: { scope: true, requirements: true, strategy: STRATEGIES.hybrid },
  // the htn plan worked through by the agent loop (planner/agenda.js)
  'htn-agent': { scope: true, requirements: true, strategy: STRATEGIES.htn, agenda: true },
  // htn with a 20/40/50/75/100-feature domain (planner/featureCatalog.js)
  'htn-20': { scope: true, requirements: true, strategy: STRATEGIES['htn-20'] },
  'htn-40': { scope: true, requirements: true, strategy: STRATEGIES['htn-40'] },
  'htn-50': { scope: true, requirements: true, strategy: STRATEGIES['htn-50'] },
  'htn-75': { scope: true, requirements: true, strategy: STRATEGIES['htn-75'] },
  'htn-100': { scope: true, requirements: true, strategy: STRATEGIES['htn-100'] },
  // the hybrid with the same domains
  ...Object.fromEntries(['20', '40', '50', '75', '100'].map(n => [`hybrid-${n}`, { scope: true, requirements: true, strategy: STRATEGIES[`hybrid-${n}`] }])),
}

const SCOPABLE_EXT = /\.(tex|bib|sty|cls|bst)$/i
const MAX_CHECK_ROUNDS = 3
// a failed planner call carries the usage of its paid attempts (llmJson.js)
const NO_USAGE = { inputTokens: 0, outputTokens: 0, latencyMs: 0 }
const WRITE_TOOLS = new Set(['edit_file', 'create_file', 'delete_file', 'move_file'])

/**
 * Tools the executor may call right now: the agent's allowedTools minus the
 * write tools the plan gives no use for.
 *
 * @param {string[]} allowedTools
 * @param {import('../tools/scope.js').Scope} scope
 */
export function currentGrant(allowedTools, scope) {
  return allowedTools.filter(name => {
    if (!WRITE_TOOLS.has(name)) return true
    if (name === 'edit_file') return scope.regions.length > 0
    if (name === 'create_file') return scope.newFiles.length > 0
    return scope.wholeFiles.length > 0
  })
}

/**
 * Every text source of the project. No cap: the HTN world and the reference
 * updates after a rename or before a delete must see every file (the
 * planner prompt bounds its own size, MAX_INLINE_CHARS in orders.js).
 *
 * @param {import('../types.js').RunContext} ctx
 */
export async function loadScopableFiles(ctx) {
  const files = []
  for (const f of ctx.context?.files ?? []) {
    if ('binary' in f || !SCOPABLE_EXT.test(f.path)) continue
    const content = await fetchDocContent(ctx, f.docId)
    if (content != null) files.push({ path: f.path, docId: f.docId, content })
  }
  return files
}

/**
 * Text of the plan_step context item.
 *
 * @param {{request: string, scope?: import('../tools/scope.js').Scope, grant: string[], contents: Record<string, string>, checks?: any[], questions?: string[]}} p
 */
export function planStepText({ request, scope, grant, contents, checks = [], questions = [] }) {
  const out = ['<plan_step>', `Task: ${request}`, '']
  if (scope) {
    out.push(
      'You may change ONLY these regions (anchor ids from list_anchors; line ranges as of now):',
      describeRegions(scope, contents),
      ''
    )
  }
  if (checks.length) {
    out.push(
      'When you finish, these requirements are checked automatically against the source, the compile log and the PDF; failing ones come back to you with evidence:',
      ...checks.map(c => `- [${c.id}] ${c.text}`),
      ''
    )
  }
  if (questions.length) {
    out.push('Conflicting requirements (not checked; ask the user if you can, otherwise keep the more specific one):', ...questions.map(q => `- ${q}`), '')
  }
  out.push(`Tools available in this step: ${grant.join(', ')}`)
  if (scope) {
    out.push(
      '',
      'Rules: make one edit per region and keep the text between regions untouched. Edits outside the regions are rejected. If the task truly needs another region (a package in the preamble, a label elsewhere, a new file), call request_scope with the anchor and the reason; do not try to work around the scope.'
    )
  }
  out.push('</plan_step>')
  return out.join('\n')
}

/**
 * Run the planner before the agent loop.
 *
 * @param {{
 *   agent: import('../agents/types.js').AgentInfo,
 *   input: import('../types.js').AgentInput,
 *   ctx: import('../types.js').RunContext,
 *   model: any,
 *   temperature?: number,
 *   signal?: AbortSignal,
 *   charge: (name: string, usage: {inputTokens: number, outputTokens: number, latencyMs: number}, output: object) => Promise<void>,
 *   generate?: any,
 *   checkEnv?: (ctx: import('../types.js').RunContext) => Promise<import('../requirements/checkers.js').CheckEnv>,
 * }} opts
 */
export async function preparePlan({ agent, input, ctx, model, temperature, signal, charge, generate, checkEnv = buildCheckEnv }) {
  const mode = PLANNER_MODES[/** @type {keyof typeof PLANNER_MODES} */ (agent.planner)] ?? PLANNER_MODES.scoped
  const request = requestInConversation(input)
  const files = await loadScopableFiles(ctx)
  const allowed = agent.allowedTools
  /** @type {string[]} */
  const unknown = []

  if ('agenda' in mode) {
    const agenda = await prepareAgenda({ strategy: mode.strategy, input, ctx, model, temperature, signal, charge, generate, checkEnv, files, allowed })
    if (agenda) return agenda
  } else if ('strategy' in mode) {
    const direct = await prepareDirect({ strategy: mode.strategy, input, ctx, model, temperature, signal, charge, generate, checkEnv, files })
    if (direct) return direct
  }

  // ── Scope ────────────────────────────────────────────────────────────────
  /** @type {import('../tools/scope.js').Scope | undefined} */
  let scope
  let plannedRegions = 0
  if (mode.scope) {
    scope = emptyScope()
    ctx.scope = scope
    const selection = input.selection
      ? {
          path: ctx.context?.files?.find(f => 'docId' in f && f.docId === input.selection?.docId)?.path,
          fromLine: (input.selection.fromLine ?? 0) + 1,
          toLine: (input.selection.toLine ?? 0) + 1,
        }
      : null
    let plan
    try {
      const res = await planScope({ model, request, selection, files, temperature, abortSignal: signal, generate })
      plan = res.value
      await charge('planner.scope', res, { plan })
    } catch (err) {
      // A planner failure must not leave the agent unable to act: fall back
      // to whole-file scope on every scopable file and record why.
      plan = { regions: files.map(f => ({ path: f.path, anchor: 'file' })), newFiles: [], reason: `fallback: ${err.message}` }
      await charge('planner.scope', err.usage ?? NO_USAGE, { plan, error: err.message })
    }
    plannedRegions = plan.regions.length
    for (const { path, anchor } of plan.regions) {
      const file = files.find(f => f.path === path)
      if (!file || !grantRegion(scope, path, file.content, anchor)) unknown.push(`${path} ${anchor}`)
    }
    for (const p of plan.newFiles ?? []) if (!scope.newFiles.includes(p)) scope.newFiles.push(p)

    const s = scope
    s.arbiter = async ask => {
      const res = await arbitrateScope({ model, request, granted: describeRegions(s), ask, temperature, abortSignal: signal, generate })
      await charge('planner.arbitrate', res, { ask, decision: res.value })
      return res.value
    }
    ctx.guard = async (toolName, toolInput, runCtx) => {
      if (!currentGrant(allowed, s).includes(toolName)) {
        s.outOfScopeRejections++
        return `Tool ${toolName} is not available in this plan step. Use request_scope if the task needs a region you were not granted.`
      }
      return scopeGuard(toolName, toolInput, runCtx)
    }
  }

  // ── Requirements ─────────────────────────────────────────────────────────
  /** @type {any[]} */
  let checks = []
  /** @type {string[]} */
  const questions = []
  /** @type {any[]|null} */
  let lastResults = null
  let rounds = 0
  if (mode.requirements) {
    try {
      const res = await extractRequirements({ model, request, anchors: renderAnchors(files), temperature, abortSignal: signal, generate })
      const all = leaves(res.value.requirements)
      const { conflicts, dropped } = resolveConflicts(all, Object.fromEntries(files.map(f => [f.path, f.content])))
      checks = all.filter(l => !dropped.has(l.id))
      for (const c of conflicts.filter(c => c.resolution === 'ask')) {
        const a = all.find(l => l.id === c.a)
        const b = all.find(l => l.id === c.b)
        questions.push(`"${a?.text}" vs "${b?.text}" (same ${c.key}, same scope)`)
      }
      await charge('planner.requirements', res, { requirements: res.value.requirements, conflicts })
    } catch (err) {
      await charge('planner.requirements', err.usage ?? NO_USAGE, { error: err.message })
    }
  }

  const grant = () => (scope ? currentGrant(allowed, scope) : allowed)

  /** Run the checks once and record them as a run step. */
  async function check() {
    const started = Date.now()
    const env = await checkEnv(ctx)
    lastResults = await runChecks(checks, env)
    await charge('planner.check', { inputTokens: 0, outputTokens: 0, latencyMs: Date.now() - started }, { round: rounds, results: lastResults })
    return lastResults
  }

  return {
    grant,
    stepText: async () => {
      /** @type {Record<string, string>} */
      const contents = {}
      for (const r of scope?.regions ?? []) {
        if (contents[r.path] != null) continue
        const f = files.find(x => x.path === r.path)
        const live = f ? await fetchDocContent(ctx, f.docId) : null
        if (live != null) contents[r.path] = live
      }
      return planStepText({ request, scope, grant: grant(), contents, checks, questions })
    },
    /**
     * Called when the model stops issuing tool calls. Returns feedback to
     * continue with, or null when the run may end (all checks pass, no
     * checks, or the check rounds are used up).
     */
    onStop: async () => {
      if (checks.length === 0 || rounds >= MAX_CHECK_ROUNDS) return null
      rounds++
      const results = await check()
      const failing = results.filter(r => !r.pass)
      if (failing.length === 0) return null
      return [
        '<requirement_check>',
        `${failing.length} of ${results.length} requirements fail. Fix them, then finish:`,
        ...failing.map(f => `- [${f.id}] ${f.text}: ${f.evidence}`),
        'The checks are generated automatically and can be wrong. If a check contradicts the request itself, do not distort the document to satisfy it: say which check is wrong in your reply and finish.',
        '</requirement_check>',
      ].join('\n')
    },
    /** Final numbers for the run (re-checks if the last check is stale). */
    summary: async () => {
      if (checks.length && (lastResults == null || lastResults.some(r => !r.pass))) {
        await check()
      }
      return {
        plannedRegions,
        unknownAnchors: unknown,
        scopeRequests: scope?.log.length ?? 0,
        scopeApproved: scope?.log.filter(l => l.approved).length ?? 0,
        outOfScopeRejections: scope?.outOfScopeRejections ?? 0,
        requirements: checks.length,
        requirementsPassed: lastResults ? lastResults.filter(r => r.pass).length : null,
        checkRounds: rounds,
        conflictsAsked: questions.length,
      }
    },
  }
}

/**
 * The request with the conversation before it: a follow-up ("yes, do that",
 * "now the next chapter") means nothing without the turns it answers. The
 * planner runs outside the history-aware agent loop, so it gets the last
 * turns as text (each clipped), then the current request.
 *
 * @param {import('../types.js').AgentInput} input
 */
export function requestInConversation(input, maxMessages = 6, maxChars = 1500) {
  const prior = (input.chatHistory ?? []).filter(m => m.content?.trim()).slice(-maxMessages)
  if (!prior.length) return input.userMessage
  const clip = t => (t.length > maxChars ? `${t.slice(0, maxChars)} […]` : t)
  return [
    'Earlier in this conversation (context only; it is already done):',
    ...prior.map(m => `${m.role === 'assistant' ? 'Assistant' : 'User'}: ${clip(m.content.trim())}`),
    '',
    `Current request (do this):\n${input.userMessage}`,
  ].join('\n')
}

/**
 * htn mode: plan work orders and execute them without the agent loop.
 * Returns null (caller falls back) when the plan needs new files, names no
 * region, or cannot be parsed.
 */
/**
 * Plan with a strategy: the planner call, binding, features and expansion,
 * with one correction round. Null when no executable plan came out.
 */
async function planWithStrategy({ strategy, input, ctx, model, temperature, signal, charge, generate, files }) {
  const request = requestInConversation(input)
  const selection = input.selection
    ? {
        path: ctx.context?.files?.find(f => 'docId' in f && f.docId === input.selection?.docId)?.path,
        fromLine: (input.selection.fromLine ?? 0) + 1,
        toLine: (input.selection.toLine ?? 0) + 1,
      }
    : null
  // Paths of every project file (binary too: a rename/remove may target one).
  const paths = new Set((ctx.context?.files ?? []).map(f => f.path))
  let plan
  let bound
  let expansion
  let feedback
  // A plan that names a missing anchor or does not decompose (a method's
  // precondition fails) gets one correction round with the exact reason.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await planOrders({ strategy, model, request, files, selection, feedback, temperature, abortSignal: signal, generate })
      plan = res.value
      await charge('planner.orders', res, { plan, attempt })
    } catch (err) {
      await charge('planner.orders', err.usage ?? NO_USAGE, { error: err.message })
      return null
    }
    bound = bindOrders(plan, files)
    // features become tasks, checks and hints before decomposition
    const applied = strategy.features ? applyFeatures(plan, bound.orders, strategy.featureTier, request) : null
    expansion = strategy.expand({ plan, bound, files, paths })
    await charge('planner.expand', { inputTokens: 0, outputTokens: 0, latencyMs: 0 }, {
      strategy: strategy.name,
      ...(applied?.dropped.length ? { unbackedSlots: applied.dropped } : {}),
      ...(applied?.conflicts.length ? { placementConflicts: applied.conflicts } : {}),
      ...(expansion.ok ? { primitives: expansion.primitives } : { error: expansion.error }),
    })
    const problems = [
      ...(bound.unknown.length ? [`these anchors do not exist: ${bound.unknown.join(', ')} (use only ids from the listing, or "new" for a new file)`] : []),
      ...(expansion.ok ? [] : [`the tasks cannot be executed: ${expansion.error}`]),
    ]
    if (problems.length === 0) break
    feedback = `Your previous plan was rejected: ${problems.join('; ')}. Send the corrected plan.`
  }
  if (!expansion?.ok || expansion.primitives.length === 0) return null
  return { request, plan, bound, primitives: expansion.primitives }
}

async function prepareDirect({ strategy, input, ctx, model, temperature, signal, charge, generate, checkEnv, files }) {
  const planned = await planWithStrategy({ strategy, input, ctx, model, temperature, signal, charge, generate, files })
  if (!planned) return null
  const { request, plan, bound, primitives } = planned
  const { scope, orders, unknown } = bound
  ctx.scope = scope
  const projectChecks = plan.checks.some(c => c.kind === 'compile_clean')
    ? plan.checks
    : [...plan.checks, { kind: 'compile_clean', params: {}, text: 'compiles without errors' }]
  let outcome = null
  return {
    grant: () => [],
    stepText: async () => '',
    onStop: async () => null,
    execute: async () => {
      outcome = await executePlan({
        strategy, ctx, model, request, plan, orders, primitives, projectChecks, scope, files, temperature,
        abortSignal: signal, generate, charge, checkEnv,
      })
      return outcome
    },
    summary: async () => ({
      executor: strategy.name,
      plannedRegions: orders.length,
      unknownAnchors: unknown,
      droppedChecks: bound.dropped,
      requirements: outcome?.results.length ?? 0,
      requirementsPassed: outcome ? outcome.results.filter(r => r.pass).length : null,
      checkRounds: outcome ? outcome.repairs + 1 : 0,
      repairs: outcome?.repairs ?? 0,
      symbolicRepairs: outcome?.symbolic ?? 0,
      reverted: outcome?.reverted ?? false,
      primitives: primitives.map(p => `${p.name} ${p.args.join(' ')}`),
      extraRegions: outcome?.extras ?? [],
      deterministic: outcome?.ops ?? [],
    }),
  }
}

/**
 * htn-agent: plan like htn, then hand the to-do list to the agent loop.
 */
async function prepareAgenda({ strategy, input, ctx, model, temperature, signal, charge, generate, checkEnv, files, allowed }) {
  const planned = await planWithStrategy({ strategy, input, ctx, model, temperature, signal, charge, generate, files })
  if (!planned) return null
  const { request, plan, bound, primitives } = planned
  const arbiter = scope => async ask => {
    const res = await arbitrateScope({ model, request, granted: describeRegions(scope), ask, temperature, abortSignal: signal, generate })
    await charge('planner.arbitrate', res, { ask, decision: res.value })
    return res.value
  }
  return prepareAgendaRun({ ctx, request, allowed, plan, orders: bound.orders, primitives, files, arbiter, charge, checkEnv })
}
