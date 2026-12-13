// @ts-check

import { APICallError, generateText } from 'ai'

/**
 * @callback RecordStep  stores one LLM call as a step of the run
 * @param {{name: string, startedAt: Date, finishedAt: Date, input: unknown, output: unknown, usage: {inputTokens: number, outputTokens: number, cachedInputTokens?: number}}} step
 * @returns {Promise<void>}
 */

/**
 * The tool loop: call the model with the rendered context, run the tools it
 * asks for, add everything to the context, and repeat until it calls no tool.
 * It knows nothing about runs, billing or agents: the caller records the steps
 * and decides what the final text means.
 *
 * @param {{
 *   cm: import('./context/ContextManager.js').ContextManager,
 *   agentName: string,
 *   model: any,
 *   tools: Record<string, any>,
 *   temperature?: number,
 *   maxSteps: number,
 *   signal: AbortSignal,
 *   recordStep: RecordStep,
 *   shouldStop?: () => boolean,
 *   generate?: (options: any) => Promise<any>,
 * }} p  shouldStop: asked after every step, once its tool calls are in the context
 * @returns {Promise<string>} the last text the model wrote; '' if it wrote none
 */
export async function runAgentLoop({
  cm,
  agentName,
  model,
  tools,
  temperature,
  maxSteps,
  signal,
  recordStep,
  shouldStop = () => false,
  generate = generateText,
}) {
  let finalText = ''
  for (let i = 0; i < maxSteps; i++) {
    if (signal.aborted) break
    const startedAt = new Date()
    const messages = await cm.render()

    const call = () => generate({ model, tools, messages, abortSignal: signal, ...(temperature != null ? { temperature } : {}) })
    let result
    try {
      result = await call()
    } catch (err) {
      // the SDK retries by status code: an answer that came with 200 but could not be read is asked again here, once
      if (signal.aborted || !(APICallError.isInstance(err) && err.statusCode != null && err.statusCode < 300)) throw err
      result = await call()
    }

    const finishedAt = new Date()
    // Persist reasoning per step so subsequent turns can replay it. Some
    // models (DeepSeek-R1 family) require the prior assistant's reasoning
    // to be round-tripped or they reject the next request. ReasoningPart's
    // metadata field is providerOptions in @ai-sdk/provider-utils.
    const reasoning = (result.reasoning ?? []).map(r => ({
      text: r.text ?? '',
      providerOptions: r.providerOptions ?? null,
    }))
    await recordStep({
      name: 'llm.complete',
      startedAt,
      finishedAt,
      input: { messages },
      output: {
        text: result.text ?? '',
        reasoning,
        toolCalls: result.toolCalls ?? [],
        toolResults: result.toolResults ?? [],
        finishReason: result.finishReason,
      },
      usage: {
        inputTokens:
          result.usage?.inputTokens ?? result.usage?.promptTokens ?? 0,
        outputTokens:
          result.usage?.outputTokens ?? result.usage?.completionTokens ?? 0,
        // what the provider read from its prompt cache, billed for less
        cachedInputTokens: result.usage?.inputTokenDetails?.cacheReadTokens ?? 0,
      },
    })

    // Emit reasoning into the context BEFORE tool_calls so the rendered
    // assistant message has reasoning parts at the start of its content.
    for (const r of reasoning) {
      if (!r.text) continue
      await cm.add({
        kind: 'reasoning',
        role: 'assistant',
        source: { kind: 'agent', ref: agentName },
        content: r.text,
        addedBy: 'llm:assistant',
        meta: { stepIndex: i, providerOptions: r.providerOptions },
      })
    }

    // what the model wrote next to its calls comes before them, as it wrote it
    if (result.text) {
      await cm.add({
        kind: 'assistant_message',
        role: 'assistant',
        source: { kind: 'agent', ref: agentName },
        content: result.text,
        addedBy: 'llm:assistant',
        meta: { stepIndex: i },
      })
      finalText = result.text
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

    if (shouldStop() || !(toolCalls.length > 0)) break
  }
  return finalText
}
