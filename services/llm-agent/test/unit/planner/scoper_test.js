// @ts-check
import { expect } from 'chai'
import { z } from 'zod'
import { callJson, extractJson } from '../../../app/js/planner/llmJson.js'
import { currentGrant, preparePlan } from '../../../app/js/planner/index.js'
import { emptyScope } from '../../../app/js/tools/scope.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

const DOC = '\\documentclass{article}\n\\begin{document}\nP1.\n\nP2.\n\nP3.\n\\end{document}'

/** Fake generateText that replies with the given texts in order. */
function fakeGenerate(...replies) {
  let i = 0
  const calls = []
  const fn = async opts => {
    calls.push(opts)
    return { text: replies[Math.min(i++, replies.length - 1)], usage: { inputTokens: 10, outputTokens: 5 } }
  }
  fn.calls = calls
  return fn
}

describe('planner', function () {
  afterEach(restoreFetch)

  it('extractJson tolerates fences and LaTeX backslashes', function () {
    expect(extractJson('```json\n{"a": "\\usepackage"}\n```')).to.deep.equal({ a: '\\usepackage' })
    expect(extractJson('nope')).to.equal(null)
  })

  it('callJson retries until the reply validates and sums usage', async function () {
    const generate = fakeGenerate('not json', '{"x": "wrong"}', '{"x": 3}')
    const res = await callJson({ model: null, system: 's', prompt: 'p', schema: z.object({ x: z.number() }), generate })
    expect(res.value).to.deep.equal({ x: 3 })
    expect(res.inputTokens).to.equal(30)
    expect(generate.calls[2].prompt).to.include('invalid')
  })

  it('grants write tools only when the plan uses them', function () {
    const scope = emptyScope()
    const allowed = ['read_file', 'edit_file', 'create_file', 'delete_file', 'request_scope']
    expect(currentGrant(allowed, scope)).to.deep.equal(['read_file', 'request_scope'])
    scope.regions.push({ path: 'main.tex', anchor: 'par:1', from: 0, to: 1, text: 'x' })
    expect(currentGrant(allowed, scope)).to.deep.equal(['read_file', 'edit_file', 'request_scope'])
  })

  it('preparePlan grants the planned anchors and guards other tools', async function () {
    stubFetch(async () => fakeResponse(200, { lines: DOC.split('\n') }))
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const charged = []
    const generate = fakeGenerate(
      '{"regions":[{"path":"main.tex","anchor":"par:1"},{"path":"main.tex","anchor":"par:3"}],"newFiles":[],"reason":"named"}',
      '{"approved": false, "note": "not asked"}'
    )
    const plan = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file', 'edit_file', 'create_file', 'request_scope'] }),
      input: /** @type {any} */ ({ userMessage: 'edit paragraph 1 and 3' }),
      ctx,
      model: null,
      charge: async (name, usage) => charged.push([name, usage.inputTokens]),
      generate,
    })
    // @ts-ignore
    expect(ctx.scope.regions.map(r => r.text)).to.deep.equal(['P1.', 'P3.'])
    expect(plan.grant()).to.deep.equal(['read_file', 'edit_file', 'request_scope'])
    // @ts-ignore
    expect(await ctx.guard('create_file', { path: 'a.tex' }, ctx)).to.include('not available')
    expect(await plan.stepText()).to.include('par:3')
    // @ts-ignore
    const decision = await ctx.scope.arbiter({ path: 'main.tex', anchor: 'par:2', reason: 'x' })
    expect(decision.approved).to.equal(false)
    expect(charged.map(c => c[0])).to.deep.equal(['planner.scope', 'planner.arbitrate'])
  })

  it('falls back to whole-file scope when the planner fails', async function () {
    stubFetch(async () => fakeResponse(200, { lines: DOC.split('\n') }))
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['edit_file'] }),
      input: /** @type {any} */ ({ userMessage: 'x' }),
      ctx,
      model: null,
      charge: async () => {},
      generate: fakeGenerate('garbage'),
    })
    // @ts-ignore
    expect(ctx.scope.regions[0].anchor).to.equal('file')
  })
})
