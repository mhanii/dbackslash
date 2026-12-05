// @ts-check

import logger from '@overleaf/logger'
import settings from '@overleaf/settings'
import { generateText } from 'ai'

import {
  appendContextItem,
  appendStep,
  finalizeRun,
  incrementUsage,
  markContextItemReplaced,
} from './AgentStore.js'
import { getAgent, defaultAgent } from './agents/registry.js'
import { buildTools } from './tools/index.js'
import { createModel } from './providers/vercelPortkey.js'
import { calcCostUsd } from './cost/priceTable.js'
import { ContextManager } from './context/ContextManager.js'
import { preparePlan } from './planner/index.js'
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
 * Entry point for the agent loop. Called without await (fire-and-forget)
 * so the HTTP response can return immediately with the runId.
 *
 * @param {string} runId
 * @param {import('./types.js').AgentInput} input
 * @param {Date} startedAt
 * @param {{ agentName?: string, model?: string, maxSteps?: number, temperature?: number }} [opts]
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
    const plannerModel = opts.model ?? agent.model ?? settings.llm?.defaultModel

    // Planned agents (doc/htn-llm-research.md): the planner fixes the edit
    // scope and tool grant before the loop. Its LLM calls are recorded as
    // their own steps and billed to the run like any other step.
    const plan = agent.planner
      ? await preparePlan({
          agent,
          input,
          ctx: runCtx,
          model,
          temperature,
          signal,
          charge: async (name, usage, output) => {
            const costUsd = calcCostUsd(
              plannerModel,
              usage.inputTokens,
              usage.outputTokens
            )
            totalOutputTokens += usage.outputTokens
            totalCostUsd += costUsd
            const finishedAt = new Date()
            await appendStep(runId, {
              name,
              startedAt: new Date(finishedAt.getTime() - usage.latencyMs),
              finishedAt,
              // planner/executor calls keep their full exchange (system,
              // prompt, raw replies) so every run can be inspected
              input: usage.trace ? { system: usage.trace.system, prompt: usage.trace.prompt } : {},
              output: usage.trace ? { ...output, replies: usage.trace.replies } : output,
              metadata: {
                model: plannerModel,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                costUsd,
                latencyMs: usage.latencyMs,
              },
            })
            await incrementUsage(runId, {
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              costUsd,
            })
          },
        })
      : null
    let planStepShown = ''

    const maxSteps = opts.maxSteps ?? agent.maxSteps ?? 20
    let finalText = ''

    // Work-order plans (htn) execute without the agent loop.
    const direct = plan?.execute ? await plan.execute() : null
    if (direct) finalText = direct.text

    for (let i = 0; !direct && i < maxSteps; i++) {
      if (signal.aborted) break
      if (plan) {
        const text = await plan.stepText()
        if (text !== planStepShown) {
          await cm.add({
            kind: 'plan_step',
            role: 'user',
            source: { kind: 'planner', ref: agent.planner },
            content: text,
            addedBy: 'planner',
          })
          planStepShown = text
        }
      }
      const stepStart = new Date()
      const messages = await cm.render()

      const result = await generateText({
        model,
        tools,
        ...(plan ? { activeTools: plan.grant() } : {}),
        messages,
        abortSignal: signal,
        ...(temperature != null ? { temperature } : {}),
      })

      const stepEnd = new Date()
      // Persist reasoning per step so subsequent turns can replay it. Some
      // models (DeepSeek-R1 family) require the prior assistant's reasoning
      // to be round-tripped or they reject the next request. ReasoningPart's
      // metadata field is providerOptions in @ai-sdk/provider-utils.
      const reasoning = (result.reasoning ?? []).map(r => ({
        text: r.text ?? '',
        providerOptions: r.providerOptions ?? null,
      }))
      const stepModel = opts.model ?? agent.model ?? settings.llm?.defaultModel
      const stepInputTokens =
        result.usage?.inputTokens ?? result.usage?.promptTokens ?? 0
      const stepOutputTokens =
        result.usage?.outputTokens ?? result.usage?.completionTokens ?? 0
      const stepCostUsd = calcCostUsd(
        stepModel,
        stepInputTokens,
        stepOutputTokens
      )
      totalOutputTokens += stepOutputTokens
      totalCostUsd += stepCostUsd
      await appendStep(runId, {
        name: 'llm.complete',
        startedAt: stepStart,
        finishedAt: stepEnd,
        input: { messages },
        output: {
          text: result.text ?? '',
          reasoning,
          toolCalls: result.toolCalls ?? [],
          toolResults: result.toolResults ?? [],
          finishReason: result.finishReason,
        },
        metadata: {
          model: stepModel,
          inputTokens: stepInputTokens,
          outputTokens: stepOutputTokens,
          costUsd: stepCostUsd,
          latencyMs: stepEnd.getTime() - stepStart.getTime(),
        },
      })
      await incrementUsage(runId, {
        inputTokens: stepInputTokens,
        outputTokens: stepOutputTokens,
        costUsd: stepCostUsd,
      })

      // Emit reasoning into the context BEFORE tool_calls so the rendered
      // assistant message has reasoning parts at the start of its content.
      for (const r of reasoning) {
        if (!r.text) continue
        await cm.add({
          kind: 'reasoning',
          role: 'assistant',
          source: { kind: 'agent', ref: agent.name },
          content: r.text,
          addedBy: 'llm:assistant',
          meta: { stepIndex: i, providerOptions: r.providerOptions },
        })
      }

      const toolCalls = result.toolCalls ?? []
      const toolResults = result.toolResults ?? []
      for (const tc of toolCalls) {
        await cm.add({
          kind: 'tool_call',
          role: 'assistant',
          source: { kind: 'tool', ref: tc.toolName },
          content: {
            toolCallId: tc.toolCallId,
            name: tc.toolName,
            args: tc.input ?? tc.args ?? {},
          },
          addedBy: 'llm:assistant',
          meta: { toolCallId: tc.toolCallId, stepIndex: i },
        })
      }
      const resultIds = new Set(toolResults.map(tr => tr.toolCallId))
      for (const tr of toolResults) {
        await cm.add({
          kind: 'tool_output',
          role: 'tool',
          source: { kind: 'tool', ref: tr.toolName },
          content: tr.output ?? tr.result ?? null,
          addedBy: `tool:${tr.toolName}`,
          meta: { toolCallId: tr.toolCallId, stepIndex: i },
        })
      }
      // Synthesize an error tool_output for any tool_call that did not get
      // paired with a result (e.g. parallel call timed out or threw). The
      // Vercel SDK rejects the next prompt if any tool_call lacks a matching
      // tool_result, so we emit a placeholder that's still informative to the
      // model.
      for (const tc of toolCalls) {
        if (resultIds.has(tc.toolCallId)) continue
        await cm.add({
          kind: 'tool_output',
          role: 'tool',
          source: { kind: 'tool', ref: tc.toolName },
          content: `Tool ${tc.toolName} did not return a result (timed out or failed). Try a smaller request, or call this tool alone instead of in parallel.`,
          addedBy: `tool:${tc.toolName}`,
          meta: { toolCallId: tc.toolCallId, stepIndex: i, synthesized: true },
        })
      }
      if (result.text) {
        await cm.add({
          kind: 'assistant_message',
          role: 'assistant',
          source: { kind: 'agent', ref: agent.name },
          content: result.text,
          addedBy: 'llm:assistant',
          meta: { stepIndex: i },
        })
        finalText = result.text
      }

      // ask_question terminates the run: the user owes the next message and
      // the model has no useful work to do until they reply. The tool execute
      // function sets runCtx.pendingQuestion; we check after the step so the
      // tool's call/result pair has been persisted into the run trace.
      if (runCtx.pendingQuestion) break

      if (!(result.toolCalls?.length > 0)) {
        // Planned agents with requirement checks: the model's "done" is
        // verified symbolically; failing requirements come back as feedback.
        const feedback = plan ? await plan.onStop() : null
        if (!feedback) break
        await cm.add({
          kind: 'user_message',
          role: 'user',
          source: { kind: 'planner', ref: 'requirement_check' },
          content: feedback,
          addedBy: 'planner',
          meta: { stepIndex: i },
        })
      }
    }

    if (plan && !signal.aborted) {
      const summaryStart = new Date()
      const summary = await plan.summary()
      await appendStep(runId, {
        name: 'planner.summary',
        startedAt: summaryStart,
        finishedAt: new Date(),
        input: {},
        output: summary,
        metadata: { ...summary },
      })
    }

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
