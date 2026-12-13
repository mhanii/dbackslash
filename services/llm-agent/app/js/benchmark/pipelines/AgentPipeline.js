// @ts-check

import Settings from '@overleaf/settings'
import { Pipeline } from './Pipeline.js'
import { ObjectId, mongoClient } from '../../mongodb.js'
import { callWeb } from '../../tools/utils.js'
import { createRun, getStepsForRunInProject } from '../../AgentStore.js'
import { run as runAgent } from '../../AgentManager.js'
import { getAgent } from '../../agents/registry.js'

const SEED_DOC_LINES = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\end{document}',
]

/**
 * Drives the LIVE agent (AgentManager + real tools) against a fresh throwaway
 * project per task, then extracts the resulting files for evaluation.
 *
 * Unlike DirectLLM this measures the shipped system end-to-end: edits go
 * through document-updater's agent-replace (tracked changes and all), compiles
 * go through the real web compile route. Requires the full dev stack running
 * (web, document-updater, mongo, redis, clsi, docstore) — see doc/benchmark.md.
 *
 * The reasoning technique under test is selected via `agentName` (a bench-*
 * entry in agents/registry.js). Projects are created under `userId` and are
 * NOT deleted afterwards — they double as a browsable trace of every run.
 */
export class AgentPipeline extends Pipeline {
  /**
   * @param {Object} opts
   * @param {string} opts.agentName  - bench agent registry key
   * @param {string} opts.userId    - owner of the throwaway projects
   * @param {string} opts.model     - overrides the agent's model
   * @param {number} [opts.temperature] - overrides the agent's temperature
   * @param {number} [opts.features] - overrides a planned agent's number of features
   */
  constructor({ agentName, userId, model, temperature, features }) {
    super()
    if (!agentName) {
      throw new Error('agent pipeline requires --agent <bench agent name>')
    }
    if (!getAgent(agentName)) {
      throw new Error(`unknown agent "${agentName}" — see agents/registry.js`)
    }
    if (!userId) {
      throw new Error(
        'agent pipeline requires a project owner: pass --user-id or set BENCHMARK_USER_ID'
      )
    }
    this.agentName = agentName
    this.userId = userId
    this.model = model
    this.temperature = temperature
    this.features = features
  }

  get name() {
    return `agent:${this.agentName}`
  }

  /**
   * @param {import('./Pipeline.js').PipelineInput} input
   * @returns {Promise<import('./Pipeline.js').PipelineOutput>}
   */
  async run(input) {
    const taskId = input.metadata?.taskId ?? 'unknown'
    const projectName = `bench-${this.agentName}-${taskId}-${Date.now().toString(36)}`

    const { projectId } = await callWeb('POST', '/internal/agent/create-project', {
      userId: this.userId,
      projectName,
      // Edit scenarios (scripts/e2e-scoped-edits.mjs) seed a real document.
      docLines: input.metadata?.seedDocLines ?? SEED_DOC_LINES,
    })

    const context = await callWeb('GET', 
      `/internal/project/${projectId}/agent/context`
    )
    const mainDoc = context.files.find(f => f.path === 'main.tex')
    if (!mainDoc || !('docId' in mainDoc)) {
      throw new Error(`project ${projectId} has no main.tex after creation`)
    }

    /** @type {import('../../types.js').AgentInput} */
    const agentInput = {
      projectId,
      userId: this.userId,
      conversationId: new ObjectId().toHexString(),
      userMessage: input.prompt,
      context,
      currentFile: { path: 'main.tex', docId: mainDoc.docId },
      chatHistory: [],
      agentName: this.agentName,
    }

    const runId = await createRun(projectId, agentInput)
    // Awaited (unlike the fire-and-forget HTTP path). runAgent never throws —
    // failures are finalized into the run doc's output, read back below.
    await runAgent(runId, agentInput, new Date(), {
      agentName: this.agentName,
      model: this.model,
      temperature: this.temperature,
      features: this.features,
    })

    const runDoc = await getStepsForRunInProject(projectId, runId)
    const files = await extractProjectFiles(projectId)

    const steps = (runDoc?.steps ?? []).map(mapRunStep)
    steps.unshift({
      name: 'create-project',
      startedAt: null,
      finishedAt: null,
      metadata: { projectId, projectName, runId },
    })

    const totals = {
      inputTokens: sumMeta(runDoc?.steps, 'inputTokens'),
      outputTokens: sumMeta(runDoc?.steps, 'outputTokens'),
      latencyMs: sumMeta(runDoc?.steps, 'latencyMs'),
    }

    // An agent cut off by the step cap while still issuing tool calls left the
    // document in an unverified, half-repaired state. That is a budget
    // artifact, not a reasoning failure — flag it so it can be separated from
    // genuine model errors instead of silently depressing the arm's score.
    // Planner steps (planner.*) are not loop iterations; finishReason lives
    // on the step output, not its metadata.
    const llmSteps = (runDoc?.steps ?? []).filter(
      s => (s.name ?? 'llm.complete') === 'llm.complete'
    )
    const maxSteps = getAgent(this.agentName)?.maxSteps
    const truncated =
      maxSteps != null &&
      llmSteps.length >= maxSteps &&
      llmSteps.at(-1)?.output?.finishReason === 'tool-calls'

    return {
      files,
      entrypoint: pickEntrypoint(files),
      steps,
      totals,
      truncated,
      error:
        runDoc?.output?.type === 'error' ? runDoc.output.content : undefined,
    }
  }
}

/**
 * One JSONL step per LLM iteration, with the tool calls it issued inline —
 * enough to count compile iterations and tool usage without storing full
 * tool payloads (edit_file args carry whole documents).
 * @param {import('../../types.js').RunStep} step
 */
function mapRunStep(step) {
  const toolCalls = (step.output?.toolCalls ?? []).map(tc => tc.toolName)
  /** @type {import('./Pipeline.js').PipelineStep} */
  const mapped = {
    name:
      (step.name ?? 'llm.complete') === 'llm.complete' ? 'llm-call' : step.name,
    startedAt: toIso(step.startedAt),
    finishedAt: toIso(step.finishedAt),
    metadata: {
      ...(step.metadata ?? {}),
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      finishReason: step.output?.finishReason,
    },
  }
  if (step.error) mapped.error = step.error
  return mapped
}

function toIso(d) {
  if (!d) return null
  return d instanceof Date ? d.toISOString() : new Date(d).toISOString()
}

function sumMeta(steps, key) {
  return (steps ?? []).reduce((acc, s) => acc + (s.metadata?.[key] ?? 0), 0)
}

/**
 * Read every text doc's current content straight from document-updater —
 * the source of truth for in-flight edits, no flush needed. The raw doc text
 * is already the accept-all-changes view (tracked deletes live in ranges,
 * not in the text).
 * @param {string} projectId
 * @returns {Promise<Array<{path: string, content: string}>>}
 */
async function extractProjectFiles(projectId) {
  const context = await callWeb('GET', `/internal/project/${projectId}/agent/context`)
  const files = []
  for (const f of context.files) {
    if (!('docId' in f)) continue // binary — nothing the agent can have written
    const res = await fetch(
      `${Settings.apis.documentUpdater.url}/project/${projectId}/doc/${f.docId}`,
      { signal: AbortSignal.timeout(10_000) }
    )
    if (!res.ok) {
      throw new Error(
        `document-updater getDoc ${f.path} failed with HTTP ${res.status}`
      )
    }
    const doc = await res.json()
    files.push({ path: f.path, content: (doc.lines ?? []).join('\n') })
  }
  return files
}

/** @param {Array<{path: string, content: string}>} files */
function pickEntrypoint(files) {
  if (files.some(f => f.path === 'main.tex')) return 'main.tex'
  const root = files.find(f => f.content.includes('\\documentclass'))
  return root?.path ?? files[0]?.path ?? 'main.tex'
}

/**
 * Owner of the throwaway projects: `explicit` (a --user-id flag, or
 * BENCHMARK_USER_ID), else the first user (in dev there is usually one).
 * @param {string} [explicit]
 */
export async function benchmarkOwner(explicit = process.env.BENCHMARK_USER_ID) {
  if (explicit) return explicit
  const user = await mongoClient.db().collection('users').findOne({}, { projection: { _id: 1, email: 1 }, sort: { _id: 1 } })
  if (!user) throw new Error('no users: pass --user-id or set BENCHMARK_USER_ID (create an admin at /launchpad first)')
  process.stderr.write(`benchmark projects owner: ${user.email} (${user._id})\n`)
  return user._id.toString()
}
