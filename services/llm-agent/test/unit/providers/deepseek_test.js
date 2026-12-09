import { expect } from 'chai'
import Settings from '@overleaf/settings'
import { DeepSeekProvider } from '../../../app/js/providers/DeepSeekProvider.js'
import { providerFromEnv } from '../../../app/js/providers/index.js'
import { createModel, deepSeekModel, isDeepSeek } from '../../../app/js/providers/vercelPortkey.js'

describe('providers/deepseek', function () {
  const realFetch = globalThis.fetch
  afterEach(function () {
    globalThis.fetch = realFetch
  })

  it('maps Portkey slugs to the DeepSeek API model ids', function () {
    expect(deepSeekModel('@deepseek/deepseek-v4-flash')).to.equal('deepseek-v4-flash')
    expect(deepSeekModel('deepseek-chat')).to.equal('deepseek-chat')
    expect(isDeepSeek('@deepseek/deepseek-v4-flash')).to.equal(true)
    expect(isDeepSeek('gpt-4o')).to.equal(false)
  })

  describe('createModel', function () {
    let saved
    beforeEach(function () {
      saved = { deepseek: Settings.llm.deepseek, portkey: Settings.llm.portkey, cacheStore: Settings.llm.cacheStore }
      Settings.llm.portkey = { apiKey: 'p' }
      // the provider's own model, not the cache around it
      Settings.llm.cacheStore = false
    })
    afterEach(function () {
      Object.assign(Settings.llm, saved)
    })
    const url = m => m.config.url({ path: '/chat/completions' })

    it('sends DeepSeek slugs straight to DeepSeek with the bare id when the key is set', function () {
      Settings.llm.deepseek = { apiKey: 'k', baseURL: 'https://ds.test' }
      const m = /** @type {any} */ (createModel('@deepseek/deepseek-v4-flash'))
      expect([m.provider, m.modelId, url(m)]).to.deep.equal(['deepseek.chat', 'deepseek-v4-flash', 'https://ds.test/chat/completions'])
    })

    it('keeps other models on Portkey, and DeepSeek too without the key', function () {
      Settings.llm.deepseek = { apiKey: 'k', baseURL: 'https://ds.test' }
      const o = /** @type {any} */ (createModel('gpt-4o'))
      expect([o.provider, url(o)]).to.deep.equal(['openai.chat', 'https://api.portkey.ai/v1/chat/completions'])
      Settings.llm.deepseek = { apiKey: '' }
      const d = /** @type {any} */ (createModel('@deepseek/deepseek-v4-flash'))
      expect([d.modelId, url(d)]).to.deep.equal(['@deepseek/deepseek-v4-flash', 'https://api.portkey.ai/v1/chat/completions'])
    })
  })

  it('calls the DeepSeek chat endpoint with the bare model id and reads the reply', async function () {
    let seen
    globalThis.fetch = async (url, init) => {
      seen = { url, init, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({ model: 'deepseek-v4-flash', choices: [{ message: { content: 'score: 9' }, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3 } }))
    }
    const p = new DeepSeekProvider({ apiKey: 'k', baseURL: 'https://api.deepseek.com/' })
    const r = await p.complete({ model: '@deepseek/deepseek-v4-flash', system: 'judge', messages: [{ role: 'user', content: 'x' }], temperature: 0 })
    expect(seen.url).to.equal('https://api.deepseek.com/chat/completions')
    expect(seen.init.headers.Authorization).to.equal('Bearer k')
    expect(seen.body).to.include({ model: 'deepseek-v4-flash', temperature: 0 })
    expect(r).to.include({ text: 'score: 9', inputTokens: 12, outputTokens: 3 })
  })

  it('throws with the API status on an error reply', async function () {
    globalThis.fetch = async () => new Response('bad key', { status: 401 })
    const p = new DeepSeekProvider({ apiKey: 'k' })
    let err
    await p.complete({ model: '@deepseek/deepseek-v4-flash', messages: [] }).catch(e => (err = e))
    expect(err?.message).to.include('DeepSeek 401')
  })

  it('providerFromEnv routes the judge by model: DeepSeek direct, others through Portkey', async function () {
    const saved = { deepseek: Settings.llm.deepseek, portkey: Settings.llm.portkey }
    const seen = []
    globalThis.fetch = async url => {
      seen.push(String(url))
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: {} }))
    }
    try {
      Settings.llm.deepseek = { apiKey: 'k', baseURL: 'https://ds.test' }
      Settings.llm.portkey = { apiKey: 'p' }
      const p = providerFromEnv()
      const gateway = /** @type {any} */ (p).gateway
      let viaPortkey = null
      gateway.complete = async r => ((viaPortkey = r.model), { text: 'ok' })
      await p.complete({ model: '@deepseek/deepseek-v4-flash', messages: [] })
      await p.complete({ model: 'gpt-4o', messages: [] })
      expect(seen).to.deep.equal(['https://ds.test/chat/completions'])
      expect(viaPortkey).to.equal('gpt-4o')
      // DeepSeek key only: other models fail with a clear error
      Settings.llm.portkey = { apiKey: '' }
      const err = await providerFromEnv().complete({ model: 'gpt-4o', messages: [] }).catch(e => e)
      expect(err.message).to.include('no provider for model gpt-4o')
    } finally {
      Object.assign(Settings.llm, saved)
    }
  })
})

