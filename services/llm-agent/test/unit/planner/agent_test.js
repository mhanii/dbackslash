// @ts-check
import { expect } from 'chai'
import { Agent } from '../../../app/js/planner/agent.js'

describe('planner/agent', function () {
  it('does not send the reasoning of an earlier answer again', async function () {
    /** @type {any[][]} */
    const sent = []
    const generate = async ({ messages }) => {
      sent.push(messages)
      return { text: `answer ${sent.length}`, reasoning: [{ text: `thinking ${sent.length}` }], toolCalls: [], toolResults: [], finishReason: 'stop', usage: {} }
    }
    const agent = new Agent({ name: 'write', system: 'S', ctx: /** @type {any} */ ({ runId: 'r', projectId: 'p' }), llm: { model: null, abortSignal: new AbortController().signal, generate }, recordStep: async () => {} })
    expect(await agent.say('first', { tools: {}, maxSteps: 1 })).to.equal('answer 1')
    await agent.say('second', { tools: {}, maxSteps: 1 })
    const parts = sent[1].flatMap(m => (Array.isArray(m.content) ? m.content : [m.content]))
    expect(JSON.stringify(parts)).to.include('answer 1').and.not.include('thinking 1')
  })

  it('sends again the reasoning of an answer cut off at the limit, which holds its draft', async function () {
    /** @type {any[][]} */
    const sent = []
    const generate = async ({ messages }) => {
      sent.push(messages)
      return sent.length === 1
        ? { text: '', reasoning: [{ text: 'draft so far' }], toolCalls: [], toolResults: [], finishReason: 'length', usage: {} }
        : { text: 'done', reasoning: [], toolCalls: [], toolResults: [], finishReason: 'stop', usage: {} }
    }
    const agent = new Agent({ name: 'write', system: 'S', ctx: /** @type {any} */ ({ runId: 'r', projectId: 'p' }), llm: { model: null, abortSignal: new AbortController().signal, generate }, recordStep: async () => {} })
    await agent.say('first', { tools: {}, maxSteps: 1 })
    await agent.say('second', { tools: {}, maxSteps: 1 })
    expect(JSON.stringify(sent[1])).to.include('draft so far')
  })

  it('caps the output of a call at the limit it is given', async function () {
    const caps = []
    const generate = async options => (caps.push(options.maxOutputTokens), { text: 'ok', toolCalls: [], toolResults: [], finishReason: 'stop', usage: {} })
    const make = extra => new Agent({ name: 'write', system: 'S', ctx: /** @type {any} */ ({ runId: 'r', projectId: 'p' }), llm: { model: null, abortSignal: new AbortController().signal, generate }, recordStep: async () => {}, ...extra })
    await make({ maxOutputTokens: 32_000 }).say('a', { tools: {}, maxSteps: 1 })
    await make({}).say('b', { tools: {}, maxSteps: 1 })
    expect(caps).to.deep.equal([32_000, 64_000])
  })

  it('knows when its last answer was cut off at the limit', async function () {
    const reasons = ['length', 'stop']
    const generate = async () => ({ text: '', toolCalls: [], toolResults: [], finishReason: reasons.shift(), usage: {} })
    const agent = new Agent({ name: 'write', system: 'S', ctx: /** @type {any} */ ({ runId: 'r', projectId: 'p' }), llm: { model: null, abortSignal: new AbortController().signal, generate }, recordStep: async () => {} })
    await agent.say('a', { tools: {}, maxSteps: 1 })
    expect(agent.cutOff).to.equal(true)
    await agent.say('b', { tools: {}, maxSteps: 1 })
    expect(agent.cutOff).to.equal(false)
  })
})
