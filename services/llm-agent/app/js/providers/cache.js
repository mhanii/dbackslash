// @ts-check

import { createHash } from 'node:crypto'
import Settings from '@overleaf/settings'
import { mongoClient } from '../mongodb.js'

/**
 * A cache of LLM answers, for tests and benchmarks (LLM_CACHE=1): a request
 * that was made before, exactly the same, gets the answer it got then and
 * costs nothing. What is new goes to the provider and is stored.
 *
 * The n-th time a run makes the same request, it gets the n-th answer stored
 * for it, so a retry is not answered with what it retries. Token counts are
 * those of the original call: runs stay comparable, but they are not what
 * was paid. Failures are not stored. The request is stored too, to see why
 * one was not found.
 */

/**
 * Where the answers are; tests replace it. answerMiss, when set, answers what
 * is not in the cache instead of the provider (benchmark/seedCache.js).
 * @type {{collection: () => any, answerMiss: ((request: unknown) => Promise<any>) | null}}
 */
export const cacheStore = { collection: () => mongoClient.db().collection('llm_cache'), answerMiss: null }

/** How often this process has made each request. @type {Map<string, number>} */
const seen = new Map()

export const cacheStats = { hits: 0, misses: 0 }

export const isCacheOn = () => !!Settings.llm?.cache

/**
 * @template T
 * @param {unknown} request  everything the answer depends on
 * @param {() => Promise<T>} call
 * @returns {Promise<T>}
 */
export async function cached(request, call) {
  const hash = createHash('sha256').update(JSON.stringify(request)).digest('hex')
  const n = seen.get(hash) ?? 0
  seen.set(hash, n + 1)
  const key = `${hash}:${n}`
  const hit = await cacheStore.collection().findOne({ _id: /** @type {any} */ (key) })
  if (hit) {
    cacheStats.hits++
    return /** @type {T} */ (hit.answer)
  }
  cacheStats.misses++
  const answer = cacheStore.answerMiss ? await cacheStore.answerMiss(request) : await call()
  await cacheStore.collection().updateOne({ _id: /** @type {any} */ (key) }, { $set: { answer, request, createdAt: new Date() } }, { upsert: true })
  return answer
}

/**
 * For Vercel AI SDK models (wrapLanguageModel): the agents, planner and writers.
 * @type {import('ai').LanguageModelMiddleware}
 */
export const cacheMiddleware = {
  specificationVersion: 'v3',
  wrapGenerate: async ({ doGenerate, params, model }) => {
    const { abortSignal, headers, ...request } = params
    const answer = await cached({ model: `${model.provider}:${model.modelId}`, ...request }, async () => {
      const { request: _sent, response, ...result } = await doGenerate()
      return { ...result, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp } }
    })
    const timestamp = answer.response?.timestamp
    return { ...answer, response: answer.response && { ...answer.response, timestamp: timestamp && new Date(timestamp) } }
  },
}
