// @ts-check
import { expect } from 'chai'
import { APICallError } from 'ai'
import { runAgentLoop } from '../../app/js/agentLoop.js'
import { ContextManager } from '../../app/js/context/ContextManager.js'

const call = (toolCallId, toolName = 'grep') => ({ toolCallId, toolName, input: { pattern: 'x' } })
const result = (toolCallId, toolName = 'grep') => ({ toolCallId, toolName, output: `out ${toolCallId}` })

/** Run the loop with the model's `replies`, in order. */
async function loop(replies, options = {}) {
  const cm = new ContextManager({
    runId: 'run',
    projectId: 'project',
    store: { appendContextItem: async () => {}, markContextItemReplaced: async () => {} },
  })
  await cm.add({ kind: 'user_message', role: 'user', source: { kind: 'user' }, content: 'hi', addedBy: 'test' })
  const requests = []
  const steps = []
  const text = await runAgentLoop({
    cm,
    agentName: 'default',
    model: 'model',
    tools: {},
    maxSteps: 5,
    signal: new AbortController().signal,
    recordStep: async step => void steps.push(step),
    generate: async request => {
      requests.push(request)
      return replies[requests.length - 1]
    },
    ...options,
  })
  return { text, requests, steps, kinds: cm.list().map(i => i.kind), cm }
}

describe('runAgentLoop', function () {
  it('feeds tool results back until the model calls no tool', async function () {
    const { text, requests, steps } = await loop([
      { reasoning: [{ text: 'think' }], toolCalls: [call('a')], toolResults: [result('a')], usage: { inputTokens: 10, outputTokens: 2 } },
      { text: 'done', usage: { promptTokens: 20, completionTokens: 3 } },
    ])
    expect(text).to.equal('done')
    expect(requests[1].messages.slice(1)).to.deep.equal([
      { role: 'assistant', content: [{ type: 'reasoning', text: 'think' }, { type: 'tool-call', toolCallId: 'a', toolName: 'grep', input: { pattern: 'x' } }] },
      { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'grep', output: { type: 'text', value: 'out a' } }] },
    ])
    expect(steps.map(s => s.usage)).to.deep.equal([{ inputTokens: 10, outputTokens: 2, cachedInputTokens: 0 }, { inputTokens: 20, outputTokens: 3, cachedInputTokens: 0 }])
    expect(steps[0].output.toolCalls).to.have.lengthOf(1)
  })

  it('asks once more when an answer came with 200 but could not be read, and not for other errors', async function () {
    const unread = new APICallError({ message: 'Failed to process successful response', url: 'u', requestBodyValues: {}, statusCode: 200 })
    let calls = 0
    const generate = async () => {
      if (++calls === 1) throw unread
      return { text: 'done' }
    }
    expect((await loop([], { generate })).text).to.equal('done')
    expect(calls).to.equal(2)
    const refused = new APICallError({ message: 'Bad request', url: 'u', requestBodyValues: {}, statusCode: 400 })
    const fail = async () => {
      throw refused
    }
    let thrown
    await loop([], { generate: fail }).catch(e => (thrown = e))
    expect(thrown).to.equal(refused)
  })

  it('sends back what the model wrote next to its calls before them, in one message', async function () {
    const { requests } = await loop([
      { reasoning: [{ text: 'think' }], text: 'Let me look.', toolCalls: [call('a')], toolResults: [result('a')] },
      { text: 'done' },
    ])
    expect(requests[1].messages.slice(1).map(m => [m.role, typeof m.content === 'string' ? m.content : m.content.map(p => p.type)])).to.deep.equal([
      ['assistant', ['reasoning', 'text', 'tool-call']],
      ['tool', ['tool-result']],
    ])
  })

  it('gives a tool call without a result a placeholder, or the next request is rejected', async function () {
    const { cm } = await loop([{ toolCalls: [call('a'), call('b')], toolResults: [result('a')] }, { text: 'done' }])
    const outputs = cm.list({ kind: 'tool_output' })
    expect(outputs.map(o => o.meta.toolCallId)).to.deep.equal(['a', 'b'])
    expect(outputs[1].content).to.include('did not return a result')
  })

  it('stops after maxSteps, with no text when the model wrote none', async function () {
    const step = { toolCalls: [call('a')], toolResults: [result('a')] }
    const { text, requests } = await loop([step, step, step], { maxSteps: 2 })
    expect(requests).to.have.lengthOf(2)
    expect(text).to.equal('')
  })

  it('stops when the caller says so, with the step in the context', async function () {
    const { requests, kinds } = await loop([{ toolCalls: [call('a')], toolResults: [result('a')] }], { shouldStop: () => true })
    expect(requests).to.have.lengthOf(1)
    expect(kinds).to.deep.equal(['user_message', 'tool_call', 'tool_output'])
  })

  it('makes no call once aborted, and passes the temperature only when set', async function () {
    const { requests } = await loop([], { signal: AbortSignal.abort() })
    expect(requests).to.have.lengthOf(0)
    expect((await loop([{ text: 'x' }])).requests[0]).to.not.have.property('temperature')
    expect((await loop([{ text: 'x' }], { temperature: 0 })).requests[0].temperature).to.equal(0)
  })
})
