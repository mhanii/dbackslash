// @ts-check
import { expect } from 'chai'
import { preparePlan } from '../../../app/js/planner/index.js'
import { buildObjectives } from '../../../app/js/planner/agenda.js'
import { bindOrders } from '../../../app/js/planner/orders.js'
import { requestScope } from '../../../app/js/tools/request_scope.js'
import { emptyScope } from '../../../app/js/tools/scope.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

const DOC = ['\\documentclass{article}', '\\begin{document}', '\\section{Intro}', 'Intro text.', '', '\\section{Methods}', 'We use a filter.', '\\end{document}'].join('\n')

/** In-memory document-updater: peek + agent-replace with pos. */
function fakeDocUpdater(initial) {
  const state = { doc: initial }
  stubFetch(async (url, opts) => {
    if (String(url).includes('agent-replace')) {
      const { old_text: o, new_text: n, pos } = JSON.parse(opts.body)
      if (state.doc.slice(pos, pos + o.length) !== o) return fakeResponse(404, {})
      state.doc = state.doc.slice(0, pos) + n + state.doc.slice(pos + o.length)
      return fakeResponse(204, null)
    }
    return fakeResponse(200, { lines: state.doc.split('\n') })
  })
  return state
}

const reply = text => async () => ({ text, usage: { inputTokens: 1, outputTokens: 1 } })

async function agendaPlan(state, planJson, compile) {
  const ctx = makeCtx()
  ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
  const steps = []
  const plan = await preparePlan({
    agent: /** @type {any} */ ({ allowedTools: ['read_file', 'edit_file', 'compile_and_check', 'list_anchors', 'request_scope', 'mark_done'], planner: 'htn-agent' }),
    input: /** @type {any} */ ({ userMessage: 'add a table' }),
    ctx,
    model: null,
    charge: async name => steps.push(name),
    generate: reply(JSON.stringify(planJson)),
    checkEnv: async () => ({ files: { 'main.tex': state.doc }, mainPath: 'main.tex', compile: async () => compile(), pdf: async () => null }),
  })
  return { plan, ctx, steps }
}

describe('planner/agenda (htn-agent)', function () {
  afterEach(restoreFetch)

  it('builds a preamble objective, then one per order with its citations and bibliography', function () {
    const files = [
      { path: 'main.tex', docId: 'd1', content: DOC },
      { path: 'refs.bib', docId: 'd2', content: '@book{a, title={A}}' },
    ]
    const plan = {
      orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'cite it', checks: [], features: [] }],
      tasks: [['use-package', 'booktabs'], ['use-class-option', 'twoside'], ['cite', 'k1', 'w1'], ['edit', 'w1']],
      checks: [],
      bibEntries: { k1: '@article{k1, title={K}}' },
      packageOptions: { booktabs: '' },
    }
    const objectives = buildObjectives({ plan, orders: bindOrders(/** @type {any} */ (plan), files).orders, files, root: files[0] })
    expect(objectives.map(o => o.id)).to.deep.equal(['preamble', 'w1'])
    expect(objectives[0].items).to.deep.equal(['load booktabs', 'pass the class option twoside to \\documentclass'])
    expect(objectives[0].scope.regions.map(r => r.anchor)).to.deep.equal(['preamble'])
    expect(objectives[1].items[0]).to.include('cite k1').and.include('@article{k1')
    expect(objectives[1].scope.regions.map(r => `${r.path} ${r.anchor}`)).to.deep.equal(['main.tex sec:2', 'refs.bib file'])
  })

  it('runs as an agent: tools follow the objective, mark_done gates on checks, then advances', async function () {
    const state = fakeDocUpdater(DOC)
    let broken = true
    const { plan, ctx } = await agendaPlan(
      state,
      {
        orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'add a table', checks: [{ text: 'a tabular', kind: 'source_contains', params: { text: '\\begin{tabular}' } }] }],
        tasks: [['use-package', 'booktabs'], ['edit', 'w1']],
      },
      () => ({ success: !broken, errors: broken ? [{ file: './main.tex', line: 1, message: 'Undefined control sequence.' }] : [], warnings: [], pageCount: 1 })
    )
    expect(plan.execute).to.equal(undefined) // the agent loop runs it
    expect(plan.grant()).to.include('edit_file').and.include('mark_done')
    expect(await plan.stepText()).to.include('[>] preamble').and.include('load booktabs')

    // the preamble objective: refused while its checks fail
    let res = await ctx.agenda.markDone('preamble')
    expect(res).to.include('Not done').and.include('booktabs')
    state.doc = state.doc.replace('\\begin{document}', '\\usepackage{booktabs}\n\\begin{document}')
    broken = false
    expect(await ctx.agenda.markDone('w1')).to.include('current objective is preamble')
    expect(await ctx.agenda.markDone('preamble')).to.include('preamble done').and.include('Next objective: w1')
    expect(ctx.scope.regions.map(r => r.anchor)).to.deep.equal(['sec:2'])

    // w1: accepted with failures after the cap
    expect(await ctx.agenda.markDone('w1')).to.include('Not done')
    expect(await ctx.agenda.markDone('w1')).to.include('Not done')
    res = await ctx.agenda.markDone('w1')
    expect(res).to.include('Accepted w1 with 1 failing check').and.include('All objectives are done')
    // after the last objective, every region of the run is open for final fixes
    expect(ctx.scope.regions.map(r => r.anchor)).to.deep.equal(['preamble', 'sec:2'])
    const summary = await plan.summary()
    expect(summary).to.include({ objectives: 2, objectivesDone: 2, doneRejected: 3 })
  })

  it('folds the preamble items into an order that already rewrites the preamble', function () {
    const files = [{ path: 'main.tex', docId: 'd1', content: DOC }]
    const plan = {
      orders: [{ id: 'w1', path: 'main.tex', anchor: 'preamble', intent: 'set up headers', checks: [], features: [] }],
      tasks: [['use-package', 'fancyhdr'], ['edit', 'w1']],
      checks: [],
    }
    const objectives = buildObjectives({ plan, orders: bindOrders(/** @type {any} */ (plan), files).orders, files, root: files[0] })
    expect(objectives.map(o => o.id)).to.deep.equal(['w1'])
    expect(objectives[0].items).to.deep.equal(['load fancyhdr'])
    expect(objectives[0].order.checks.map(c => c.kind)).to.deep.equal(['package_loaded'])
  })

  it('re-resolves a region an earlier objective changed, by its anchor', async function () {
    const state = fakeDocUpdater(DOC)
    const { ctx } = await agendaPlan(
      state,
      { orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'extend methods', checks: [] }], tasks: [['use-package', 'booktabs'], ['edit', 'w1']] },
      () => ({ success: false, errors: [], warnings: [], pageCount: 0 })
    )
    // the preamble objective also touched the methods section
    state.doc = state.doc.replace('\\begin{document}', '\\usepackage{booktabs}\n\\begin{document}').replace('We use a filter.', 'We use a Kalman filter.')
    // no output yet (empty body) is not a failure before the last objective
    expect(await ctx.agenda.markDone('preamble')).to.include('preamble done')
    expect(ctx.scope.regions.map(r => r.anchor)).to.deep.equal(['sec:2'])
    expect(ctx.scope.regions[0].text).to.include('Kalman')
  })

  it('sends region requests to the planner without blocking the agent', async function () {
    fakeDocUpdater(DOC)
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const scope = emptyScope()
    scope.async = true
    let decide
    scope.arbiter = () => new Promise(resolve => (decide = resolve))
    ctx.scope = scope
    const res = await requestScope({ path: 'main.tex', anchor: 'preamble', reason: 'needs booktabs' }, ctx)
    expect(res).to.include('Sent to the planner')
    expect(scope.log[0]).to.include({ pending: true, approved: false })
    decide({ approved: true })
    await new Promise(r => setTimeout(r, 10))
    expect(scope.log[0]).to.include({ pending: false, approved: true })
    expect(scope.regions.map(r => r.anchor)).to.deep.equal(['preamble'])
  })
})
