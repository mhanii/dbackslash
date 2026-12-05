// @ts-check

import { describeRegions, emptyScope, fetchDocContent, grantRegion, scopeGuard } from '../tools/scope.js'
import { arbitrateScope, planScope } from './scoper.js'

/**
 * Glue between the planner and the agent loop (AgentManager.run). An agent
 * opts in with `planner: 'scoped'` in its registry entry.
 *
 * The planner runs before the loop, sets ctx.scope (allowed regions) and
 * ctx.guard (rejects writes and tools outside the plan), and gives the loop a
 * `plan_step` context item plus the per-iteration tool grant.
 */

const SCOPABLE_EXT = /\.(tex|bib|sty|cls|bst)$/i
const MAX_FILES = 12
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
 * @param {import('../types.js').RunContext} ctx
 */
async function loadScopableFiles(ctx) {
  const files = []
  for (const f of ctx.context?.files ?? []) {
    if (files.length >= MAX_FILES) break
    if ('binary' in f || !SCOPABLE_EXT.test(f.path)) continue
    const content = await fetchDocContent(ctx, f.docId)
    if (content != null) files.push({ path: f.path, docId: f.docId, content })
  }
  return files
}

/**
 * Text of the plan_step context item.
 *
 * @param {string} request
 * @param {import('../tools/scope.js').Scope} scope
 * @param {string[]} grant
 * @param {Record<string, string>} contents
 */
export function planStepText(request, scope, grant, contents) {
  return [
    '<plan_step>',
    `Task: ${request}`,
    '',
    'You may change ONLY these regions (anchor ids from list_anchors; line ranges as of now):',
    describeRegions(scope, contents),
    '',
    `Tools available in this step: ${grant.join(', ')}`,
    '',
    'Rules: make one edit per region and keep the text between regions untouched. Edits outside the regions are rejected. If the task truly needs another region (a package in the preamble, a label elsewhere, a new file), call request_scope with the anchor and the reason; do not try to work around the scope.',
    '</plan_step>',
  ].join('\n')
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
 * }} opts
 * @returns {Promise<{ stepText: () => Promise<string>, grant: () => string[], summary: () => object }>}
 */
export async function preparePlan({ agent, input, ctx, model, temperature, signal, charge, generate }) {
  const scope = emptyScope()
  ctx.scope = scope
  const request = input.userMessage
  const files = await loadScopableFiles(ctx)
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
    // A planner failure must not leave the agent unable to act: fall back to
    // whole-file scope on every scopable file and record why.
    plan = { regions: files.map(f => ({ path: f.path, anchor: 'file' })), newFiles: [], reason: `fallback: ${err.message}` }
    await charge('planner.scope', { inputTokens: 0, outputTokens: 0, latencyMs: 0 }, { plan, error: err.message })
  }

  const unknown = []
  for (const { path, anchor } of plan.regions) {
    const file = files.find(f => f.path === path)
    if (!file || !grantRegion(scope, path, file.content, anchor)) unknown.push(`${path} ${anchor}`)
  }
  for (const p of plan.newFiles ?? []) if (!scope.newFiles.includes(p)) scope.newFiles.push(p)

  scope.arbiter = async ask => {
    const res = await arbitrateScope({
      model,
      request,
      granted: describeRegions(scope),
      ask,
      temperature,
      abortSignal: signal,
      generate,
    })
    await charge('planner.arbitrate', res, { ask, decision: res.value })
    return res.value
  }

  const allowed = agent.allowedTools
  ctx.guard = async (toolName, toolInput, runCtx) => {
    if (!currentGrant(allowed, scope).includes(toolName)) {
      scope.outOfScopeRejections++
      return `Tool ${toolName} is not available in this plan step. Use request_scope if the task needs a region you were not granted.`
    }
    return scopeGuard(toolName, toolInput, runCtx)
  }

  return {
    grant: () => currentGrant(allowed, scope),
    stepText: async () => {
      /** @type {Record<string, string>} */
      const contents = {}
      for (const r of scope.regions) {
        if (contents[r.path] != null) continue
        const f = files.find(x => x.path === r.path)
        const live = f ? await fetchDocContent(ctx, f.docId) : null
        if (live != null) contents[r.path] = live
      }
      return planStepText(request, scope, currentGrant(allowed, scope), contents)
    },
    summary: () => ({
      plannedRegions: plan.regions.length,
      unknownAnchors: unknown,
      scopeRequests: scope.log.length,
      scopeApproved: scope.log.filter(l => l.approved).length,
      outOfScopeRejections: scope.outOfScopeRejections,
    }),
  }
}
