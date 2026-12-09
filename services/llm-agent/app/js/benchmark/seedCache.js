// @ts-check

import { generateText } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { ObjectId, db } from '../mongodb.js'
import { cacheStore } from '../providers/cache.js'
import { JudgeEvaluator } from './evaluator/JudgeEvaluator.js'

/**
 * Fill the LLM cache from runs that were recorded, without paying for a call.
 *
 * The run is made again on the code as it is, and each LLM call is answered
 * with the recorded answer to the very same request: the same messages, tool
 * results and reasoning, word for word. The cache then holds the keys that a
 * real run of this code computes. A call that was not recorded fails, and is
 * not stored: where the code takes another path than the recording, the
 * replay of that task stops there, and a real run pays from that call on.
 *
 * @typedef {{prompt: unknown, answer: unknown}} Recorded
 */

/** What a request says, without what does not reach the model as text. */
const canon = prompt =>
  JSON.stringify(
    /** @type {any[]} */ (prompt).map(m => ({
      role: m.role,
      content: (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(({ providerOptions, providerMetadata, ...part }) => part),
    }))
  )

/** The prompt a model gets for these messages, as the SDK converts them. @param {any[]} messages */
async function promptOf(messages) {
  let prompt
  const model = new MockLanguageModelV3({
    doGenerate: async options => {
      prompt = options.prompt
      return { content: [], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } }, warnings: [] }
    },
  })
  await generateText({ model, messages })
  return prompt
}

const RAW_FINISH = { 'tool-calls': 'tool_calls', stop: 'stop', length: 'length', 'content-filter': 'content_filter' }

/** The answer of the model, as the cache keeps it, from a recorded step. */
function answerOf(step) {
  const { output, metadata = {} } = step
  return {
    content: [
      ...(output.reasoning ?? []).filter(r => r.text).map(r => ({ type: 'reasoning', text: r.text, ...(r.providerOptions ? { providerMetadata: r.providerOptions } : {}) })),
      ...(output.text ? [{ type: 'text', text: output.text }] : []),
      ...(output.toolCalls ?? []).map(c => ({ type: 'tool-call', toolCallId: c.toolCallId, toolName: c.toolName, input: JSON.stringify(c.input ?? {}) })),
    ],
    finishReason: { unified: output.finishReason, raw: RAW_FINISH[output.finishReason] },
    usage: { inputTokens: { total: metadata.inputTokens ?? 0 }, outputTokens: { total: metadata.outputTokens ?? 0 } },
    warnings: [],
    response: { modelId: metadata.model, timestamp: step.finishedAt },
  }
}

/**
 * Answer the cache's misses from these rows of a benchmark run.
 * @param {any[]} rows  rows of the jsonl; one per task, the last one counts
 * @param {{model: string, temperature?: number, maxTokens?: number}} judge  as the run is configured
 * @returns {Promise<{recorded: {llm: number, judge: number}, stored: number, missing: number}>}
 *   recorded: answers found in the runs; stored, missing: misses of the cache answered from them, or not
 */
export async function seedCacheFrom(rows, judge) {
  /** @type {Map<string, unknown[]>} */
  const answers = new Map()
  const add = (key, answer) => answers.set(key, [...(answers.get(key) ?? []), answer])
  let llm = 0
  let judged = 0
  const last = [...new Map(rows.map(r => [r.taskId, r])).values()]
  for (const row of last) {
    const runId = row.steps?.find(s => s.name === 'create-project')?.metadata?.runId
    const run = runId && (await db.agentRuns.findOne({ _id: new ObjectId(runId) }))
    for (const step of run?.steps ?? []) {
      if (!step.input?.messages || !step.output) continue
      add(`llm ${canon(await promptOf(step.input.messages))}`, answerOf(step))
      llm++
    }
    if (row.judge?.rawText != null) {
      // the request the judge makes for this document
      let request
      const capture = { complete: async r => ((request = r), { text: '{"score": 0}' }) }
      await new JudgeEvaluator({ provider: /** @type {any} */ (capture), ...judge }).evaluate({ task: { prompt: row.prompt, reference: row.reference }, output: row.output, compileResult: { compileSuccess: true } })
      const { rawText, reasoningText, model, inputTokens, outputTokens, latencyMs } = row.judge
      add(`judge ${JSON.stringify(request)}`, { text: rawText, reasoningText, model, inputTokens, outputTokens, latencyMs, finishReason: 'stop' })
      judged++
    }
  }
  const result = { recorded: { llm, judge: judged }, stored: 0, missing: 0 }
  cacheStore.answerMiss = async request => {
    const r = /** @type {any} */ (request)
    const key = r.prompt ? `llm ${canon(r.prompt)}` : `judge ${JSON.stringify(r)}`
    const left = answers.get(key)
    if (!left?.length) {
      result.missing++
      throw new Error('not in the recorded run: not cached')
    }
    result.stored++
    return left.shift()
  }
  return result
}
