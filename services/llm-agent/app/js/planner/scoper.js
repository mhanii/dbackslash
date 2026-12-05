// @ts-check

import { z } from 'zod'
import { listAnchors } from '../latex/structure.js'
import { callJson } from './llmJson.js'

/**
 * Phase-B planner: decides which regions of which files a request may
 * change (doc/htn-llm-research.md). The executor (the agent loop) is then
 * held to those regions by tools/scope.js, and asks this planner again,
 * through request_scope, when it believes it needs more.
 */

export const ScopePlanSchema = z.object({
  regions: z
    .array(z.object({ path: z.string(), anchor: z.string() }))
    .describe('regions that must change'),
  newFiles: z.array(z.string()).default([]),
  reason: z.string().default(''),
})

export const ScopeDecisionSchema = z.object({
  approved: z.boolean(),
  note: z.string().default(''),
})

const SCOPE_SYSTEM = `You plan the edit scope of a LaTeX editing agent. Given a user request and the anchors of the project's files, choose the SMALLEST set of anchors that must change to satisfy the request, plus the anchors the change implies (e.g. "preamble" when a new package is needed, a .bib file when a citation is added).

Rules:
- Use only anchor ids that appear in the listing ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k").
- Prefer the most specific anchor: a paragraph over its section, a section over the body, the body over the whole file.
- If the request names regions ("paragraph 1 and 5", "the table", "the conclusions"), map each to its anchor; do NOT include the regions in between.
- If the request concerns the whole document (fix all errors, change the global font, write the document from scratch), use "file".
- If a new file must be created, put its path in newFiles.
Reply with ONLY a JSON object: {"regions": [{"path": "...", "anchor": "..."}], "newFiles": ["..."], "reason": "one sentence"}`

const ARBITER_SYSTEM = `You are the planner supervising a LaTeX editing agent that may only edit the regions you granted. The agent asks to widen its scope. Approve only if the region is genuinely needed to satisfy the user's request (including implied changes such as a package in the preamble or a matching label), and deny edits the user did not ask for. Reply with ONLY a JSON object: {"approved": true|false, "note": "one sentence"}`

/**
 * Render the anchors of every text file the planner may scope.
 *
 * @param {Array<{path: string, content: string}>} files
 */
export function renderAnchors(files) {
  return files
    .map(f => {
      const rows = listAnchors(f.content).map(
        a => `  ${a.id.padEnd(16)} lines ${a.fromLine}-${a.toLine}  ${a.title}`
      )
      return `${f.path}\n${rows.join('\n')}`
    })
    .join('\n\n')
}

/**
 * @param {{ model: any, request: string, selection?: {path?: string, fromLine?: number, toLine?: number} | null, files: Array<{path: string, content: string}>, temperature?: number, abortSignal?: AbortSignal, generate?: any }} opts
 */
export async function planScope({ model, request, selection, files, temperature, abortSignal, generate }) {
  const sel = selection?.path
    ? `\nThe user selected ${selection.path} lines ${selection.fromLine}-${selection.toLine}.`
    : ''
  return callJson({
    model,
    system: SCOPE_SYSTEM,
    prompt: `User request:\n${request}${sel}\n\nAnchors:\n${renderAnchors(files)}`,
    schema: ScopePlanSchema,
    temperature,
    abortSignal,
    generate,
  })
}

/**
 * @param {{ model: any, request: string, granted: string, ask: {path: string, anchor: string, reason: string}, temperature?: number, abortSignal?: AbortSignal, generate?: any }} opts
 */
export async function arbitrateScope({ model, request, granted, ask, temperature, abortSignal, generate }) {
  return callJson({
    model,
    system: ARBITER_SYSTEM,
    prompt: `User request:\n${request}\n\nCurrently granted:\n${granted}\n\nThe agent asks for ${ask.path} ${ask.anchor} because: ${ask.reason}`,
    schema: ScopeDecisionSchema,
    temperature,
    abortSignal,
    generate,
  })
}
