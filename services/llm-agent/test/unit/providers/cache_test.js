// @ts-check
import { expect } from 'chai'
import { MockLanguageModelV3 } from 'ai/test'
import { generateText, wrapLanguageModel } from 'ai'
import { cached, cacheMiddleware, cacheStore } from '../../../app/js/providers/cache.js'

/** A collection in memory. */
function memory() {
  const docs = new Map()
  return {
    docs,
    findOne: async ({ _id }) => docs.get(_id) ?? null,
    updateOne: async ({ _id }, { $set }) => void docs.set(_id, { _id, ...$set }),
  }
}

describe('providers/cache', function () {
  let store
  beforeEach(function () {
    store = memory()
    cacheStore.collection = () => /** @type {any} */ (store)
  })

  it('answers a request made before without calling, and the n-th repeat with the n-th answer', async function () {
    let calls = 0
    const ask = () => cached({ q: 'same' }, async () => `answer ${++calls}`)
    expect([await ask(), await ask()]).to.deep.equal(['answer 1', 'answer 2'])
    // a new run: the counts start again
    const fresh = await import(`../../../app/js/providers/cache.js?run=${Date.now()}`)
    fresh.cacheStore.collection = () => store
    expect([await fresh.cached({ q: 'same' }, async () => 'new'), await fresh.cached({ q: 'same' }, async () => 'new')]).to.deep.equal(['answer 1', 'answer 2'])
    expect(await fresh.cached({ q: 'other' }, async () => 'new')).to.equal('new')
  })

  it('answers a miss with answerMiss instead of the provider, when it is set', async function () {
    cacheStore.answerMiss = async () => 'recorded'
    try {
      expect(await cached({ q: 'seeded' }, async () => 'paid')).to.equal('recorded')
    } finally {
      cacheStore.answerMiss = null
    }
    expect(await cached({ q: 'seeded' }, async () => 'paid')).to.equal('paid')
    expect([...store.docs.values()].map(d => d.answer)).to.include('recorded')
  })

  it('stores nothing when the call fails', async function () {
    await expect(cached({ q: 'fails' }, async () => { throw new Error('no') })).to.be.rejectedWith('no')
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
})
