// @ts-check

import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import Settings from '@overleaf/settings'
import { mongoClient } from '../mongodb.js'

/**
 * A cache of LLM answers. Every answer is stored (LLM_CACHE_STORE=0 turns that
 * off). Tests and benchmarks (LLM_CACHE=1) also read it: the same input gets
 * the same output, so a prompt that was sent before, word for word (system
 * prompt, messages, tool results, earlier answers), to the same model, gets
 * the answer it got then, whatever code sent it, and costs nothing.
 * scripts/fill-llm-cache.mjs puts every call recorded in agent_runs in it.
 *
 * The key is the model and the prompt only: tool definitions and settings
 * such as the temperature are not part of it, because old runs did not record
 * them. An answer that calls a tool the request does not offer is asked again,
 * and replaced. The n-th time a run (cacheRun) sends the same prompt, it gets the n-th answer
 * stored for it, so a retry is not answered with what it retries. Token counts
 * are those of the original call: runs stay comparable, but they are not what
 * was paid. Failures are not stored.
 *
 * @typedef {{kind: 'model'|'complete', model: string, prompt: any[]}} CacheInput
 *   model: a Vercel model's answer (agents, planner, writers); complete: an LlmProvider's (the judge)
 */

/** Where the answers are; tests replace it. */
export const cacheStore = { collection: () => mongoClient.db().collection('llm_cache') }

/** How often a run has sent each prompt; outside a run, the process. @type {AsyncLocalStorage<Map<string, number>>} */
const runs = new AsyncLocalStorage()
const outside = new Map()

/**
 * Count the prompts of fn on their own: a second run of the same task starts
 * from the first stored answer again, and runs side by side share nothing.
 * @template T @param {() => Promise<T>} fn @returns {Promise<T>}
 */
export const cacheRun = fn => runs.run(new Map(), fn)

export const cacheStats = { hits: 0, misses: 0 }

/** Are answers taken from the cache? */
export const isCacheOn = () => !!Settings.llm?.cache
/** Are answers stored? */
const isStoreOn = () => Settings.llm?.cacheStore !== false
/** Is the cache used at all: read, or written? */
export const isCacheUsed = () => isCacheOn() || isStoreOn()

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
 * @param {(answer: T) => boolean} [usable]  whether a stored answer still fits the request
 * @returns {Promise<T>}
 */
export async function cached(input, call, usable = () => true) {
  const hash = cacheHash(input)
  if (!isCacheOn()) {
    const answer = await call()
    // the call does not fail when storing it does
    if (isStoreOn()) await append(hash, answer).catch(() => {})
    return answer
  }
  const seen = runs.getStore() ?? outside
  const n = seen.get(hash) ?? 0
  seen.set(hash, n + 1)
  const key = `${hash}:${n}`
  const hit = await cacheStore.collection().findOne({ _id: /** @type {any} */ (key) })
  if (hit && usable(hit.answer)) {
    cacheStats.hits++
    return /** @type {T} */ (hit.answer)
  }
  cacheStats.misses++
  const answer = await call()
  if (isStoreOn()) await cacheStore.collection().updateOne({ _id: /** @type {any} */ (key) }, { [hit ? '$set' : '$setOnInsert']: { answer, createdAt: new Date() } }, { upsert: true }).catch(() => {})
  return answer
}

/** Store an answer after the ones there are for that prompt: none is overwritten. @param {string} hash @param {unknown} answer */
async function append(hash, answer) {
  for (let tries = 0; tries < 5; tries++) {
    const n = await cacheStore.collection().countDocuments({ _id: { $regex: `^${hash}:` } })
    try {
      return await cacheStore.collection().insertOne({ _id: /** @type {any} */ (`${hash}:${n}`), answer, createdAt: new Date() })
    } catch (err) {
      // another call stored one at the same moment
      if (/** @type {any} */ (err).code !== 11000) throw err
    }
  }
}

/**
 * For Vercel AI SDK models (wrapLanguageModel): the agents, planner and writers.
 * @type {import('ai').LanguageModelMiddleware}
 */
export const cacheMiddleware = {
  specificationVersion: 'v3',
  wrapGenerate: async ({ doGenerate, params, model }) => {
    const tools = new Set((params.tools ?? []).map(t => t.name))
    const answer = await cached(
      { kind: 'model', model: model.modelId, prompt: params.prompt },
      async () => {
        const { request: _sent, response, ...result } = await doGenerate()
        return { ...result, response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp } }
      },
      // the tools are not in the key: an agent may have lost one since
      stored => stored.content.every(p => p.type !== 'tool-call' || tools.has(p.toolName))
    )
    const timestamp = answer.response?.timestamp
    return { ...answer, response: answer.response && { ...answer.response, timestamp: timestamp && new Date(timestamp) } }
  },
}

/** The input of an LlmProvider request. @param {import('./LlmProvider.js').CompletionRequest} request @returns {CacheInput} */
export const completionInput = request => ({ kind: 'complete', model: request.model, prompt: [...(request.system ? [{ role: 'system', content: request.system }] : []), ...request.messages] })
