// @ts-check

import logger from '@overleaf/logger'
import settings from '@overleaf/settings'

import {
  appendContextItem,
  appendStep,
  finalizeRun,
  incrementUsage,
  markContextItemReplaced,
} from './AgentStore.js'
import { runAgentLoop } from './agentLoop.js'
import { getAgent, defaultAgent } from './agents/registry.js'
import { buildTools } from './tools/index.js'
import { createModel } from './providers/vercelPortkey.js'
import { calcCostUsd } from './cost/priceTable.js'
import { ContextManager } from './context/ContextManager.js'
import { runPlanner } from './planner/index.js'
import {
  seedSystemPrompt,
  seedChatHistory,
  seedCurrentFile,
  seedSelection,
  seedUserMessage,
} from './context/seeders.js'

function webUrl(path) {
  return new URL(path, settings.apis.web.url).toString()
}

function basicAuth() {
  return (
    'Basic ' +
    Buffer.from(
      `${settings.httpAuthUser}:${settings.httpAuthPass}`
    ).toString('base64')
  )
}

async function notifyWebAgentComplete(projectId, payload) {
  const response = await fetch(
    webUrl(`/internal/project/${projectId}/agent/complete`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: basicAuth(),
      },
      body: JSON.stringify(payload),
    }
  )
  if (!response.ok) {
    throw new Error(
      `agent completion callback failed with HTTP ${response.status}`
    )
  }
}

async function notifyWebAgentToolCall(projectId, payload) {
  const response = await fetch(
    webUrl(`/internal/project/${projectId}/agent/tool-call`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: basicAuth(),
      },
      body: JSON.stringify(payload),
    }
  )
  if (!response.ok) {
    throw new Error(
      `agent tool callback failed with HTTP ${response.status}`
    )
  }
}

async function notifyWebAgentCancelled(projectId, payload) {
  const response = await fetch(
    webUrl(`/internal/project/${projectId}/agent/cancelled`),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: basicAuth(),
      },
      body: JSON.stringify(payload),
    }
  )
  if (!response.ok) {
    throw new Error(
      `agent cancellation callback failed with HTTP ${response.status}`
    )
  }
}

// In-memory registry of in-flight runs. cancelRun() looks up the run's
// AbortController and aborts it; the run loop checks the signal between
// iterations and unwinds with type: 'cancelled'.
const activeRuns = new Map()

export function cancelRun(runId) {
  const entry = activeRuns.get(runId)
  if (!entry) return false
  entry.controller.abort()
  return true
}

/**
 * Entry point of a run. Called without await (fire-and-forget)
 * so the HTTP response can return immediately with the runId.
 *
 * @param {string} runId
 * @param {import('./types.js').AgentInput} input
 * @param {Date} startedAt
 * @param {{ agentName?: string, model?: string, maxSteps?: number, temperature?: number, features?: number }} [opts]
 */
export async function run(runId, input, startedAt, opts = {}) {
  const abortController = new AbortController()
  activeRuns.set(runId, { controller: abortController })
  const signal = abortController.signal
  // Hoisted so the catch block can include partial-run usage in the
  // completion/cancellation callback payload — the user is still billed
  // for tokens spent before an error or cancellation.
  let totalOutputTokens = 0
  let totalCostUsd = 0
  try {
    const agent =
      (opts.agentName ? getAgent(opts.agentName) : null) ?? defaultAgent()

    const cm = new ContextManager({
      runId,
      projectId: input.projectId,
      store: { appendContextItem, markContextItemReplaced },
    })

    for (const item of seedSystemPrompt(agent)) await cm.add(item)
    for (const item of await seedChatHistory(input)) await cm.add(item)
    for (const item of seedCurrentFile(input)) await cm.add(item)
    for (const item of seedSelection(input)) await cm.add(item)
    for (const item of seedUserMessage(input)) await cm.add(item)

    /** @type {import('./types.js').RunContext} */
    const runCtx = {
      projectId: input.projectId,
      userId: input.userId,
      runId,
      conversationId: input.conversationId,
      context: input.context,
      autoAcceptTrackChangesOnEdit: (input.chatHistory ?? []).length > 0,
      onToolEvent: async event => {
        try {
          await notifyWebAgentToolCall(input.projectId, {
            conversationId: input.conversationId,
            runId,
            ...event,
          })
        } catch (notifyErr) {
          logger.warn(
            { err: notifyErr, runId, projectId: input.projectId },
            'agent tool callback failed'
          )
        }
      },
    }
    const tools = buildTools(runCtx, agent.allowedTools)
    const model = createModel(opts.model ?? agent.model)
    const temperature = opts.temperature ?? agent.temperature
    const maxSteps = opts.maxSteps ?? agent.maxSteps ?? 20

    const modelName = opts.model ?? agent.model ?? settings.llm?.defaultModel

    /** @type {import('./agentLoop.js').RecordStep} every LLM call is a step of the run, and is billed */
    const recordStep = async ({ usage, startedAt: stepStart, finishedAt, ...step }) => {
      const { inputTokens, outputTokens } = usage
      const costUsd = calcCostUsd(modelName, inputTokens, outputTokens)
      totalOutputTokens += outputTokens
      totalCostUsd += costUsd
      await appendStep(runId, {
        ...step,
        startedAt: stepStart,
        finishedAt,
        metadata: {
          model: modelName,
          inputTokens,
          outputTokens,
          costUsd,
          latencyMs: finishedAt.getTime() - stepStart.getTime(),
        },
      })
      await incrementUsage(runId, { inputTokens, outputTokens, costUsd })
    }

    // Planned agents (planner/index.js) need no loop, unless no plan fits.
    const planned = agent.features != null
      ? await runPlanner({
          input,
          ctx: runCtx,
          features: opts.features ?? agent.features,
          toolNames: agent.plannerTools ?? [],
          writers: { tools: agent.writerTools ?? [], image: agent.image },
          recordStep,
          llm: {
            model,
            abortSignal: signal,
            ...(temperature != null ? { temperature } : {}),
          },
          record: async (name, usage, output) => {
            const { inputTokens = 0, outputTokens = 0, latencyMs = 0 } = usage
            const { replies, ...prompt } = usage.trace ?? {}
            const finishedAt = new Date()
            await recordStep({
              name: `planner.${name}`,
              startedAt: new Date(finishedAt.getTime() - latencyMs),
              finishedAt,
              input: prompt,
              output: { ...output, ...(replies ? { replies } : {}) },
              usage: { inputTokens, outputTokens },
            })
          },
        })
      : null
    const finalText =
      planned ??
      (await runAgentLoop({
        cm,
        agentName: agent.name,
        model,
        tools,
        temperature,
        maxSteps,
        signal,
        recordStep,
        // ask_question terminates the run: the user owes the next message and
        // the model has no useful work to do until they reply. The tool execute
        // function sets runCtx.pendingQuestion.
        shouldStop: () => runCtx.pendingQuestion != null,
      }))

    let output
    if (signal.aborted) {
      output = { type: 'cancelled', content: 'Generation cancelled by user.' }
    } else if (runCtx.pendingQuestion) {
      output = {
        type: 'question',
        content: runCtx.pendingQuestion.text,
        questions: runCtx.pendingQuestion.questions,
      }
    } else {
      // If the loop exited without the model ever producing text (e.g. maxSteps
      // exhausted by back-to-back tool calls), emit a fallback message — the web
      // service rejects empty content with 400, which would otherwise leave the
      // UI stuck in the pending state with no visible response.
      const stepBudgetExhausted = !finalText
      const content = stepBudgetExhausted
        ? `Agent stopped after ${maxSteps} steps without producing a final response. Try a more focused request.`
        : finalText
      output = {
        type: stepBudgetExhausted ? 'error' : 'text',
        content,
      }
    }
    await finalizeRun(runId, output, startedAt)
    if (output.type === 'cancelled') {
      try {
        await notifyWebAgentCancelled(input.projectId, {
          conversationId: input.conversationId,
          runId,
          userId: input.userId,
          outputTokensDelta: totalOutputTokens,
          costUsdDelta: totalCostUsd,
        })
      } catch (notifyErr) {
        logger.warn(
          { err: notifyErr, runId, projectId: input.projectId },
          'agent cancellation callback failed'
        )
      }
    } else {
      try {
        await notifyWebAgentComplete(input.projectId, {
          conversationId: input.conversationId,
          runId,
          userId: input.userId,
          content: output.content,
          ...(output.type === 'question' && output.questions
            ? { questions: output.questions }
            : {}),
          outputTokensDelta: totalOutputTokens,
          costUsdDelta: totalCostUsd,
        })
      } catch (notifyErr) {
        logger.warn(
          { err: notifyErr, runId, projectId: input.projectId },
          'agent completion callback failed'
        )
      }
    }
  } catch (err) {
    // generateText throws an AbortError-shaped error when its abortSignal
    // fires mid-call. Treat that as a clean cancellation rather than a crash.
    const aborted =
      signal.aborted ||
      err?.name === 'AbortError' ||
      err?.name === 'ResponseAborted'
    if (aborted) {
      const output = {
        type: 'cancelled',
        content: 'Generation cancelled by user.',
      }
      try {
        await finalizeRun(runId, output, startedAt)
        await notifyWebAgentCancelled(input.projectId, {
          conversationId: input.conversationId,
          runId,
          userId: input.userId,
          outputTokensDelta: totalOutputTokens,
          costUsdDelta: totalCostUsd,
        })
      } catch (cancelErr) {
        logger.warn(
          { err: cancelErr, runId },
          'failed to finalize cancelled run'
        )
      }
    } else {
      logger.error({ err, runId }, 'agent run failed')
      try {
        const output = { type: 'error', content: err.message }
        await finalizeRun(runId, output, startedAt)
        try {
          await notifyWebAgentComplete(input.projectId, {
            conversationId: input.conversationId,
            runId,
            userId: input.userId,
            content: output.content,
            outputTokensDelta: totalOutputTokens,
            costUsdDelta: totalCostUsd,
          })
        } catch (notifyErr) {
          logger.warn(
            { err: notifyErr, runId, projectId: input.projectId },
            'agent error completion callback failed'
          )
        }
      } catch (finalizeErr) {
        logger.error(
          { err: finalizeErr, runId },
          'failed to finalize errored run'
        )
      }
    }
  } finally {
    activeRuns.delete(runId)
  }
}
