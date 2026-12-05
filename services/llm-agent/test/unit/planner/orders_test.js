// @ts-check
import { expect } from 'chai'
import { preparePlan } from '../../../app/js/planner/index.js'
import { attributeFailures, bindOrders, keepEdges, markRegions, parseRegionBlocks, renderCheck } from '../../../app/js/planner/orders.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

const DOC = [
  '\\documentclass{article}',
  '\\begin{document}',
  '\\section{Intro}',
  'Intro text.',
  '',
  '\\section{Methods}',
  'We use a filter.',
  '',
  '\\section{End}',
  'Bye.',
  '\\end{document}',
].join('\n')

/** In-memory document-updater: peek + agent-replace with pos. */
function fakeDocUpdater(initial) {
  const state = { doc: initial, edits: 0 }
  stubFetch(async (url, opts) => {
    if (String(url).includes('agent-replace')) {
      const { old_text: o, new_text: n, pos } = JSON.parse(opts.body)
      if (state.doc.slice(pos, pos + o.length) !== o) return fakeResponse(404, {})
      state.doc = state.doc.slice(0, pos) + n + state.doc.slice(pos + o.length)
      state.edits++
      return fakeResponse(204, null)
    }
    if (String(url).includes('create-file')) {
      const { path, content } = JSON.parse(opts.body)
      state.created = { path, content }
      return fakeResponse(200, { path, docId: 'docNEW' })
    }
    if (String(url).includes('delete-file')) {
      state.deleted = JSON.parse(opts.body).path
      return fakeResponse(200, {})
    }
    return fakeResponse(200, { lines: state.doc.split('\n') })
  })
  return state
}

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

const envFor = state => async () => ({
  files: { 'main.tex': state.doc },
  mainPath: 'main.tex',
  compile: async () => ({ success: true, errors: [], warnings: [], pageCount: 1 }),
  pdf: async () => null,
})

async function plan(state, generate, steps) {
  const ctx = makeCtx()
  ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
  return preparePlan({
    agent: /** @type {any} */ ({ allowedTools: ['read_file', 'edit_file'], planner: 'htn' }),
    input: /** @type {any} */ ({ userMessage: 'expand methods' }),
    ctx,
    model: null,
    charge: async name => steps.push(name),
    generate,
    checkEnv: envFor(state),
  })
}

describe('planner/orders', function () {
  afterEach(restoreFetch)

  it('parses region blocks and keeps region edges', function () {
    const b = parseRegionBlocks('x <region id="w1">\nA\nB\n</region> <region id="e" path="main.tex" anchor="preamble">P</region>')
    expect(b).to.deep.equal([
      { id: 'w1', path: undefined, anchor: undefined, text: 'A\nB' },
      { id: 'e', path: 'main.tex', anchor: 'preamble', text: 'P' },
    ])
    expect(keepEdges('\nold\n\n', ' new ')).to.equal('\nnew\n\n')
  })

  it('merges an order nested inside another into the outer one', function () {
    const files = [{ path: 'main.tex', docId: 'd', content: DOC }]
    const { orders } = bindOrders(
      /** @type {any} */ ({
        orders: [
          { id: 'w1', path: 'main.tex', anchor: 'par:2', intent: 'inner', checks: [] },
          { id: 'w2', path: 'main.tex', anchor: 'sec:2', intent: 'outer', checks: [] },
          { id: 'w3', path: 'main.tex', anchor: 'sec:9', intent: 'missing', checks: [] },
        ],
      }),
      files
    )
    expect(orders.map(o => o.id)).to.deep.equal(['w2'])
    expect(orders[0].intent).to.include('inner')
  })

  it('plans, fills in one call and stops when the checks pass (no agent loop)', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'add a second paragraph on noise', checks: [{ text: 'two paragraphs', kind: 'paragraph_count', params: { min: 2 } }] }],
        checks: [],
      }),
      '<region id="w1">\n\\section{Methods}\nWe use a filter.\n\nNoise is estimated online.\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(state.doc).to.include('Noise is estimated online.\n\n\\section{End}')
    expect(out.repairs).to.equal(0)
    expect(out.results.every(r => r.pass)).to.equal(true)
    expect(steps).to.deep.equal(['planner.orders', 'planner.fill', 'planner.check'])
    const fillPrompt = generate.calls[1].prompt
    expect(fillPrompt).to.include('Intent: add a second paragraph on noise')
    expect(fillPrompt).to.include('at least 2 text paragraph(s)')
    expect(fillPrompt).to.include('%%>>> BEGIN w1\n\\section{Methods}')
    // the region is shown once (inline), not repeated inside the order
    expect(fillPrompt.split('We use a filter.').length).to.equal(2)
    expect(await p.summary()).to.include({ plannedRegions: 1, requirementsPassed: 2, repairs: 0 })
  })

  it('repairs failing checks, accepting an extra region the plan missed', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:2', intent: 'use a booktabs rule', checks: [{ text: 'has toprule', kind: 'source_contains', params: { text: '\\toprule' } }] }],
        checks: [{ text: 'booktabs', kind: 'package_loaded', params: { name: 'booktabs' } }],
      }),
      '<region id="w1">\nWe use a filter. \\toprule\n</region>',
      '<region id="x" path="main.tex" anchor="preamble">\n\\documentclass{article}\n\\usepackage{booktabs}\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(state.doc).to.include('\\usepackage{booktabs}\n\\begin{document}')
    expect(out.repairs).to.equal(1)
    expect(out.extras).to.deep.equal([{ path: 'main.tex', anchor: 'preamble', applied: true }])
    expect(out.results.every(r => r.pass)).to.equal(true)
    const repairPrompt = generate.calls[2].prompt
    expect(repairPrompt).to.include('booktabs not loaded')
    expect(repairPrompt).to.include('<preamble path="main.tex"')
    expect(repairPrompt).not.to.include('Bye.') // no whole project in repair
  })

  it('creates new files and deletes files without an agent', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [{ id: 'w1', path: 'notes.tex', anchor: 'new', intent: 'a short note', checks: [{ text: 'says hello', kind: 'source_contains', params: { text: 'Hello' } }] }],
        deleteFiles: ['old.tex'],
      }),
      '<region id="w1">\nHello note.\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(state.created).to.deep.equal({ path: 'notes.tex', content: 'Hello note.\n' })
    expect(state.deleted).to.equal('old.tex')
    expect(out.results.every(r => r.pass)).to.equal(true)
    expect(steps).to.deep.equal(['planner.orders', 'planner.files', 'planner.fill', 'planner.check'])
  })

  it('asks the planner once more when it names an anchor that does not exist', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:7', intent: 'x' }] }),
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:3', intent: 'x' }] })
    )
    const p = await plan(state, generate, steps)
    expect(generate.calls[1].prompt).to.include('do not exist: main.tex sec:7')
    expect(p.execute).to.be.a('function')
    expect(steps).to.deep.equal(['planner.orders', 'planner.orders'])
  })

  it('renders checks exactly as they are evaluated', function () {
    expect(renderCheck({ kind: 'source_contains', params: { text: 'state vector' } })).to.equal('must contain the exact text "state vector"')
    expect(renderCheck({ kind: 'source_contains', params: { text: '\\hline', absent: true } })).to.include('must NOT contain')
    expect(renderCheck({ kind: 'table_dims', params: { rows: 3, cols: 2 } })).to.include('3 data rows')
  })

  it('marks regions inline and attributes compile errors to the order that owns the line', function () {
    const files = [{ path: 'main.tex', docId: 'd', content: DOC }]
    const { orders } = bindOrders(/** @type {any} */ ({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'x', checks: [] }] }), files)
    expect(markRegions(DOC, orders)).to.include('%%>>> BEGIN w1\n\\section{Methods}')
    const { byOrder, unowned } = attributeFailures(
      [{ kind: 'compile_clean', pass: false }],
      [{ line: 7, message: 'Undefined control sequence' }, { line: 4, message: 'Missing $' }],
      orders,
      { 'main.tex': DOC },
      'main.tex'
    )
    expect(byOrder.get('w1')[0]).to.include('main.tex:7 Undefined control sequence')
    expect(unowned[0]).to.include('main.tex:4 Missing $')
  })
})
