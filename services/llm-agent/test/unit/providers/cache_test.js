// @ts-check
import { expect } from 'chai'
import { MockLanguageModelV3 } from 'ai/test'
import { generateText, jsonSchema, wrapLanguageModel } from 'ai'
import Settings from '@overleaf/settings'
import { cacheRun, cached, cacheHash, cacheMiddleware, cacheStore, completionInput } from '../../../app/js/providers/cache.js'

/** A collection in memory. */
function memory() {
  const docs = new Map()
  return {
    docs,
    findOne: async ({ _id }) => docs.get(_id) ?? null,
    countDocuments: async ({ _id: { $regex } }) => [...docs.keys()].filter(k => new RegExp($regex).test(k)).length,
    insertOne: async doc => void docs.set(doc._id, doc),
    updateOne: async ({ _id }, { $setOnInsert, $set }) => void ($set ? docs.set(_id, { _id, ...$set }) : docs.has(_id) || docs.set(_id, { _id, ...$setOnInsert })),
  }
}

/** @param {string} text @returns {import('../../../app/js/providers/cache.js').CacheInput} */
const input = text => ({ kind: 'model', model: 'deepseek-v4-flash', prompt: [{ role: 'user', content: text }] })

describe('providers/cache', function () {
  let store
  beforeEach(function () {
    store = memory()
    cacheStore.collection = () => /** @type {any} */ (store)
    Settings.llm.cache = true
  })
  afterEach(function () {
    Settings.llm.cache = false
  })

  it('counts the repeats of each run on its own', async function () {
    let calls = 0
    const ask = () => cached(input('per run'), async () => `answer ${++calls}`)
    expect(await cacheRun(async () => [await ask(), await ask()])).to.deep.equal(['answer 1', 'answer 2'])
    expect(await cacheRun(async () => [await ask(), await ask()])).to.deep.equal(['answer 1', 'answer 2'])
    expect(calls).to.equal(2)
  })

  it('without LLM_CACHE, calls every time and stores each answer after the others', async function () {
    Settings.llm.cache = false
    let calls = 0
    const ask = () => cached(input('stored'), async () => `answer ${++calls}`)
    expect([await ask(), await ask()]).to.deep.equal(['answer 1', 'answer 2'])
    expect([...store.docs.values()].map(d => [d._id.split(':')[1], d.answer])).to.deep.equal([['0', 'answer 1'], ['1', 'answer 2']])
    Settings.llm.cache = true
    expect(await cached(input('stored'), async () => 'paid')).to.equal('answer 1')
  })

  it('answers a prompt sent before without calling, and the n-th repeat with the n-th answer', async function () {
    let calls = 0
    const ask = () => cached(input('same'), async () => `answer ${++calls}`)
    expect([await ask(), await ask()]).to.deep.equal(['answer 1', 'answer 2'])
    // a new run: the counts start again
    const fresh = await import(`../../../app/js/providers/cache.js?run=${Date.now()}`)
    fresh.cacheStore.collection = () => store
    expect([await fresh.cached(input('same'), async () => 'new'), await fresh.cached(input('same'), async () => 'new')]).to.deep.equal(['answer 1', 'answer 2'])
    expect(await fresh.cached(input('other'), async () => 'new')).to.equal('new')
  })

  it('takes a prompt as the model reads it: the model with or without its provider, a string as a text part, no metadata', function () {
    const a = cacheHash({ kind: 'model', model: '@deepseek/deepseek-v4-flash', prompt: [{ role: 'user', content: 'hi' }] })
    const b = cacheHash({ kind: 'model', model: 'deepseek-v4-flash', prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi', providerOptions: { x: 1 } }] }] })
    expect(a).to.equal(b)
    expect(cacheHash({ ...input('hi'), kind: 'complete' })).to.not.equal(cacheHash(input('hi')))
    expect(cacheHash(completionInput({ system: 'S', messages: [{ role: 'user', content: 'hi' }], model: 'm' }))).to.equal(cacheHash({ kind: 'complete', model: 'm', prompt: [{ role: 'system', content: 'S' }, { role: 'user', content: 'hi' }] }))
  })

  it('stores nothing when the call fails', async function () {
    await expect(cached(input('fails'), async () => { throw new Error('no') })).to.be.rejectedWith('no')
    expect(store.docs.size).to.equal(0)
  })

  it('caches the calls of a Vercel model', async function () {
    let calls = 0
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        calls++
        return { content: [{ type: 'text', text: 'hello' }], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 5 }, outputTokens: { total: 1 } }, warnings: [], response: { id: 'r', modelId: 'm', timestamp: new Date(0) } }
      },
    })
    const wrapped = wrapLanguageModel({ model, middleware: cacheMiddleware })
    const ask = async () => (await generateText({ model: wrapped, prompt: 'hi', temperature: 0 })).text
    await ask()
    // the stored answer is what a later run gets
    for (const doc of store.docs.values()) store.docs.set(doc._id.replace(/:0$/, ':1'), JSON.parse(JSON.stringify(doc)))
    expect(await ask()).to.equal('hello')
    expect(calls).to.equal(1)
  })

  it('asks again when the stored answer calls a tool the request no longer offers', async function () {
    const answer = (content, n) => ({ content, finishReason: { unified: n ? 'stop' : 'tool-calls', raw: 'stop' }, usage: { inputTokens: { total: 5 }, outputTokens: { total: 1 } }, warnings: [], response: { id: 'r', modelId: 'm', timestamp: new Date(0) } })
    const replies = [answer([{ type: 'tool-call', toolCallId: 'c', toolName: 'get_outline', input: '{}' }], 0), answer([{ type: 'text', text: 'fresh' }], 1)]
    let calls = 0
    const model = new MockLanguageModelV3({ doGenerate: async () => replies[calls++] })
    const wrapped = wrapLanguageModel({ model, middleware: cacheMiddleware })
    const tool = { description: 't', inputSchema: jsonSchema({ type: 'object' }), execute: async () => 'x' }
    // a run when the agent had get_outline
    await cacheRun(() => generateText({ model: wrapped, prompt: 'hi', tools: { get_outline: tool } }))
    // a later run without it: the stored call is not replayed
    const { text } = await cacheRun(() => generateText({ model: wrapped, prompt: 'hi', tools: { read_file: tool } }))
    expect([text, calls]).to.deep.equal(['fresh', 2])
  })
})
