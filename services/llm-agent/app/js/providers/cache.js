// @ts-check

import { createHash } from 'node:crypto'
import Settings from '@overleaf/settings'
import { mongoClient } from '../mongodb.js'

/**
 * A cache of LLM answers, for tests and benchmarks (LLM_CACHE=1). The same
 * input gets the same output: a prompt that was sent before, word for word
 * (system prompt, messages, tool results, earlier answers), to the same model,
 * gets the answer it got then, whatever code sent it, and costs nothing. What
 * is new goes to the provider and is stored. scripts/fill-llm-cache.mjs puts
 * every call recorded in agent_runs in it.
 *
 * The key is the model and the prompt only: tool definitions and settings
 * such as the temperature are not part of it, because old runs did not record
 * them. The n-th time a run sends the same prompt, it gets the n-th answer
 * stored for it, so a retry is not answered with what it retries. Token counts
 * are those of the original call: runs stay comparable, but they are not what
 * was paid. Failures are not stored.
 *
 * @typedef {{kind: 'model'|'complete', model: string, prompt: any[]}} CacheInput
 *   model: a Vercel model's answer (agents, planner, writers); complete: an LlmProvider's (the judge)
 */

/** Where the answers are; tests replace it. */
export const cacheStore = { collection: () => mongoClient.db().collection('llm_cache') }

/** How often this process has sent each prompt. @type {Map<string, number>} */
const seen = new Map()

export const cacheStats = { hits: 0, misses: 0 }

export const isCacheOn = () => !!Settings.llm?.cache

/** '@deepseek/deepseek-v4-flash' and 'deepseek-v4-flash' are one model. @param {string} model */
const bare = model => String(model).replace(/^@[^/]+\//, '')

/**
 * What the model reads: each message's role and parts, a string as one text
 * part, without the provider's own metadata.
 * @param {any[]} prompt
 */
const canon = prompt =>
  prompt.map(m => ({
    role: m.role,
    content: (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(({ providerOptions, providerMetadata, ...part }) => part),
  }))

/** @param {CacheInput} input */
export const cacheHash = ({ kind, model, prompt }) => createHash('sha256').update(JSON.stringify({ kind, model: bare(model), prompt: canon(prompt) })).digest('hex')

/**
 * @template T
 * @param {CacheInput} input
 * @param {() => Promise<T>} call
 * @returns {Promise<T>}
 */
export async function cached(input, call) {
  const hash = cacheHash(input)
  const n = seen.get(hash) ?? 0
  seen.set(hash, n + 1)
  const key = `${hash}:${n}`
  const hit = await cacheStore.collection().findOne({ _id: /** @type {any} */ (key) })
  if (hit) {
    cacheStats.hits++
    return /** @type {T} */ (hit.answer)
  }
  cacheStats.misses++
  const answer = await call()
  await cacheStore.collection().updateOne({ _id: /** @type {any} */ (key) }, { $set: { answer, createdAt: new Date() } }, { upsert: true })
  return answer
}

/**
 * For Vercel AI SDK models (wrapLanguageModel): the agents, planner and writers.
 * @type {import('ai').LanguageModelMiddleware}
 */
export const cacheMiddleware = {
  specificationVersion: 'v3',
  wrapGenerate: async ({ doGenerate, params, model }) => {
    const answer = await cached({ kind: 'model', model: model.modelId, prompt: params.prompt }, async () => {
      const { request: _sent, response, ...result } = await doGenerate()
      return { ...result, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp } }
    })
    const timestamp = answer.response?.timestamp
    return { ...answer, response: answer.response && { ...answer.response, timestamp: timestamp && new Date(timestamp) } }
  },
}

/** The input of an LlmProvider request. @param {import('./LlmProvider.js').CompletionRequest} request @returns {CacheInput} */
export const completionInput = request => ({ kind: 'complete', model: request.model, prompt: [...(request.system ? [{ role: 'system', content: request.system }] : []), ...request.messages] })
