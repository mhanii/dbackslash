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
})
