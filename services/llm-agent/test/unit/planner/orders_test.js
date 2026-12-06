// @ts-check
import { expect } from 'chai'
import { preparePlan, requestInConversation } from '../../../app/js/planner/index.js'
import { attributeFailures, bindOrders, callText, checkOrders, codeSteps, dropDuplicateSingletons, keepEdges, lineDiff, markRegions, parseRegionBlocks, renderCheck } from '../../../app/js/planner/orders.js'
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
    if (String(url).includes('move-file') && state.failMove) return fakeResponse(500, { error: 'refused' })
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

async function plan(state, generate, steps, planner = 'htn', userMessage = 'expand methods') {
  const ctx = makeCtx()
  ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }, /** @type {any} */ ({ path: 'old.tex', fileId: 'f1', binary: true })]
  return preparePlan({
    agent: /** @type {any} */ ({ allowedTools: ['read_file', 'edit_file'], planner }),
    input: /** @type {any} */ ({ userMessage }),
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
    expect(steps).to.deep.equal(['planner.orders', 'planner.expand', 'planner.fill', 'planner.deterministic', 'planner.check'])
    const fillPrompt = generate.calls[1].prompt
    expect(fillPrompt).to.include('Intent: add a second paragraph on noise')
    expect(fillPrompt).to.include('at least 2 text paragraph(s)')
    expect(fillPrompt).to.include('%%>>> BEGIN w1\n\\section{Methods}')
    // the region is shown once (inline), not repeated inside the order
    expect(fillPrompt.split('We use a filter.').length).to.equal(2)
    // two checks of the order, and every order's placement and width checks
    expect(await p.summary()).to.include({ plannedRegions: 1, requirementsPassed: 4, repairs: 0 })
  })

  it('loads the packages the new text needs in code, without a repair', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:2', intent: 'use a booktabs rule', checks: [] }],
        checks: [{ text: 'booktabs', kind: 'package_loaded', params: { name: 'booktabs' } }],
      }),
      '<region id="w1">\nWe use a filter. \\toprule\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(state.doc).to.include('\\documentclass{article}\n\\usepackage{booktabs}\n\\begin{document}')
    expect(out.repairs).to.equal(0)
    expect(out.results.every(r => r.pass)).to.equal(true)
    expect(generate.calls).to.have.lengthOf(2)
  })

  it('orders strategy: writes orders literally, guesses no packages from the text', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:2', intent: 'use a booktabs rule', checks: [] }] }),
      '<region id="w1">\nWe use a filter. \\toprule\n</region>'
    )
    const p = await plan(state, generate, steps, 'orders')
    const out = await p.execute()
    expect(state.doc).not.to.include('{booktabs}') // the planner did not order the preamble
    expect(out.ops).to.deep.equal([])
    expect(steps).to.deep.equal(['planner.orders', 'planner.expand', 'planner.fill', 'planner.check'])
    expect(generate.calls[0].system).to.include('Include every region the change implies')
    expect(generate.calls[0].system).not.to.include('use-package')
  })

  it('orders strategy: rejects HTN-only tasks and asks the planner again', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const bad = JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'x', checks: [] }], tasks: [['use-package', 'booktabs']] })
    const generate = fakeGenerate(bad, bad)
    const p = await plan(state, generate, steps, 'orders')
    expect(p.execute).to.equal(undefined) // fell back to the agent loop
    expect(generate.calls[1].prompt).to.include('unknown task "use-package"')
  })

  it('repairs a failed contract with one targeted call, accepting an extra region', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [
          { id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'say hello', checks: [{ text: 'hello', kind: 'source_contains', params: { text: 'Hello' } }] },
          { id: 'w2', path: 'main.tex', anchor: 'par:3', intent: 'say bye', checks: [] },
        ],
      }),
      '<region id="w1">\nIntro text.\n</region>\n<region id="w2">\nGoodbye.\n</region>',
      '<region id="w1">\nHello, intro text.\n</region>\n<region id="x" path="main.tex" anchor="preamble">\n\\documentclass{article}\n% repaired\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(out.repairs).to.equal(1)
    expect(out.results.every(r => r.pass)).to.equal(true)
    const repairPrompt = generate.calls[2].prompt
    expect(repairPrompt).to.include('Failures of w1')
    expect(repairPrompt).not.to.include('<order id="w2"') // only the owner
    expect(out.extras).to.deep.equal([{ path: 'main.tex', anchor: 'preamble', applied: true }])
    expect(state.doc).to.include('% repaired')
  })

  it('applies a repair block for a region the plan already owns (from benchmark runs)', async function () {
    // 40F05998: the preamble was order w1; the repair sent it as an extra,
    // which was dropped as overlapping instead of written as w1
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [
          { id: 'w1', path: 'main.tex', anchor: 'preamble', intent: 'keep the class', checks: [] },
          { id: 'w2', path: 'main.tex', anchor: 'par:1', intent: 'say hello', checks: [{ text: 'hello', kind: 'source_contains', params: { text: 'Hello' } }] },
        ],
      }),
      '<region id="w1">\n\\documentclass{article}\n</region>\n<region id="w2">\nIntro text.\n</region>',
      '<region id="x" path="main.tex" anchor="preamble">\n\\documentclass{article}\n% repaired\n</region>\n<region id="w2">\nHello, intro text.\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(out.extras).to.deep.equal([{ path: 'main.tex', anchor: 'preamble', applied: true, as: 'w1' }])
    expect(state.doc).to.include('% repaired').and.include('Hello, intro text.')
  })

  for (const planner of ['htn', 'orders'])
  it(`${planner}: fixes a missing package named by a compile error in code (symbolic repair)`, async function () {
    // a pre-existing \midrule outside any order breaks the build
    const state = fakeDocUpdater(DOC.replace('Bye.', 'Bye. \\midrule'))
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'x', checks: [] }] }),
      '<region id="w1">\nIntro text, revised.\n</region>'
    )
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const p = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file'], planner }),
      input: /** @type {any} */ ({ userMessage: 'revise intro' }),
      ctx,
      model: null,
      charge: async name => steps.push(name),
      generate,
      checkEnv: async () => {
        const line = state.doc.split('\n').findIndex(l => l.includes('\\midrule')) + 1
        const broken = !state.doc.includes('{booktabs}')
        return {
          files: { 'main.tex': state.doc },
          mainPath: 'main.tex',
          compile: async () => ({ success: !broken, errors: broken ? [{ file: './main.tex', line, message: 'Undefined control sequence.' }] : [], warnings: [] }),
          pdf: async () => null,
        }
      },
    })
    const out = await p.execute()
    expect(out.symbolic).to.equal(1)
    expect(out.repairs).to.equal(0)
    expect(generate.calls).to.have.lengthOf(2) // plan + fill, no repair call
    expect(state.doc).to.include('\\usepackage{booktabs}')
    expect(steps).to.include('planner.symbolic-repair')
  })

  it('passes clashing package options before \\documentclass (symbolic repair)', async function () {
    const state = fakeDocUpdater(DOC.replace('\\begin{document}', '\\usepackage{tikz}\n\\usepackage[table]{xcolor}\n\\begin{document}'))
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'x', checks: [] }] }),
      '<region id="w1">\nIntro text, revised.\n</region>'
    )
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const p = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file'], planner: 'orders' }),
      input: /** @type {any} */ ({ userMessage: 'revise intro' }),
      ctx,
      model: null,
      charge: async name => steps.push(name),
      generate,
      checkEnv: async () => {
        const broken = !state.doc.includes('\\PassOptionsToPackage{table}{xcolor}')
        return {
          files: { 'main.tex': state.doc },
          mainPath: 'main.tex',
          compile: async () => ({ success: !broken, errors: broken ? [{ file: './main.tex', line: 3, message: 'LaTeX Error: Option clash for package xcolor.' }] : [], warnings: [] }),
          pdf: async () => null,
        }
      },
    })
    const out = await p.execute()
    expect(out.symbolic).to.equal(1)
    expect(generate.calls).to.have.lengthOf(2) // no LLM repair
    expect(state.doc.startsWith('\\PassOptionsToPackage{table}{xcolor}\n\\documentclass{article}')).to.equal(true)
  })

  it('creates new files and deletes files without an agent', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({
        orders: [{ id: 'w1', path: 'notes.tex', anchor: 'new', intent: 'a short note', checks: [{ text: 'says hello', kind: 'source_contains', params: { text: 'Hello' } }] }],
        tasks: [['remove-file', 'old.tex']],
      }),
      '<region id="w1">\nHello note.\n</region>'
    )
    const p = await plan(state, generate, steps)
    const out = await p.execute()
    expect(state.created).to.deep.equal({ path: 'notes.tex', content: 'Hello note.\n' })
    expect(state.deleted).to.equal('old.tex')
    expect(out.results.every(r => r.pass)).to.equal(true)
    expect(steps).to.deep.equal(['planner.orders', 'planner.expand', 'planner.fill', 'planner.deterministic', 'planner.check'])
  })

  it('orders: a failed rename leaves the references to the old name alone', async function () {
    const state = fakeDocUpdater(DOC.replace('Bye.', 'Bye. \\input{old.tex}'))
    state.failMove = true
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'x', checks: [] }], tasks: [['rename-file', 'old.tex', 'new.tex']] }),
      '<region id="w1">\nIntro text.\n</region>'
    )
    const p = await plan(state, generate, steps, 'orders')
    const out = await p.execute()
    expect(state.doc).to.include('\\input{old.tex}')
    expect(out.ops.find(o => o.step.startsWith('update-references'))?.result).to.equal('skipped: the rename failed')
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
    expect(steps).to.deep.equal(['planner.orders', 'planner.expand', 'planner.orders', 'planner.expand'])
  })

  it('renders checks exactly as they are evaluated', function () {
    expect(renderCheck({ kind: 'source_contains', params: { text: 'state vector' } })).to.equal('must contain the exact text "state vector"')
    expect(renderCheck({ kind: 'source_contains', params: { text: '\\hline', absent: true } })).to.include('must NOT contain')
    expect(renderCheck({ kind: 'table_dims', params: { rows: 3, cols: 2 } })).to.include('3 rows (or 3 rows plus a header row)')
    expect(renderCheck({ kind: 'table_dims', params: { rows: 3, cols: 2, exact: true } })).to.include('exactly 3 rows in total, the header row counted')
    expect(renderCheck({ kind: 'env_count', params: { name: 'section', equals: 2 } })).to.include('\\section{...} command(s)')
    expect(renderCheck({ kind: 'env_count', params: { name: 'figure', min: 1 } })).to.include('\\begin{figure} environment(s)')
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

  it('never duplicates \\begin{document} and friends from a region rewrite', function () {
    const outside = '\\documentclass{article}\n\\begin{document}\n\\end{document}'
    expect(dropDuplicateSingletons(outside, '\\begin{document}\n\\maketitle\nText.\n\\end{document}\n')).to.equal('\\maketitle\nText.\n')
    expect(dropDuplicateSingletons('% \\begin{document}\nx', '\\begin{document}\nA')).to.equal('\\begin{document}\nA')
  })

  it('tells the executor what code does after its edits', function () {
    const prims = [
      { name: 'insert-package', args: ['xcolor'], via: [] },
      { name: 'create-bibliography', args: ['k'], via: [] },
      { name: 'ensure-dependencies', args: ['w1'], via: [] },
    ]
    const text = codeSteps(prims, { packageOptions: { xcolor: 'table' } })
    expect(text).to.include('xcolor [table]').and.include('entries for k').and.include('never write \\usepackage')
    expect(codeSteps([{ name: 'write-region', args: ['w1'], via: [] }], { packageOptions: {} })).to.equal('')
  })

  it('lets the executor load the packages its preamble order names when the planner owns the preamble', function () {
    const prims = [{ name: 'insert-package', args: ['booktabs'], via: [] }]
    expect(codeSteps(prims, { packageOptions: {} })).to.include('do not load or redefine them')
    const hybrid = codeSteps(prims, { packageOptions: {} }, { plannerPreamble: true })
    expect(hybrid).to.include('if no order of yours loads them').and.not.include('do not load')
  })

  it('asks the executor to cite the entries of cite tasks only, not the uncited ones', function () {
    const prims = [
      { name: 'create-bibliography', args: ['k1'], via: ['cite k1 w1 [m-cite-new-bibliography]'] },
      { name: 'insert-bib-entry', args: ['k2'], via: ['add-entry k2 [m-entry-new]'] },
    ]
    const lines = codeSteps(prims, { packageOptions: {} }).split('\n')
    expect(lines.find(l => l.includes('k1'))).to.include('Cite them;').and.not.include('k2')
    expect(lines.find(l => l.includes('k2'))).to.include('only where an order').and.not.include('k1')
  })

  it('drops region checks on \\begin{document} when the region cannot hold it', function () {
    const plan = /** @type {any} */ ({
      orders: [{ id: 'w1', path: 'main.tex', anchor: 'body', intent: 'x', checks: [{ text: 'one document', kind: 'env_count', params: { name: 'document', equals: 1 } }, { text: 'hi', kind: 'source_contains', params: { text: 'Hello' } }] }],
    })
    const b = bindOrders(plan, [{ path: 'main.tex', docId: 'd', content: DOC }])
    expect(b.orders[0].checks.map(c => c.text)).to.deep.equal(['hi'])
    expect(b.dropped).to.deep.equal(['w1: one document'])
  })

  it('shows the next repair what earlier rounds changed and what failed after them', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'italic captions' }] }),
      '<region id="w1">\n\\section{Methods}\n\\captionsetup{font=itshape}\nWe use a filter.\n</region>',
      '<region id="w1">\n\\section{Methods}\n\\captionsetup{font=italic}\nWe use a filter.\n</region>',
      '<region id="w1">\n\\section{Methods}\n\\captionsetup{font=it}\nWe use a filter.\n</region>'
    )
    // the compile rejects both wrong values, as caption does
    const compile = async () => {
      const bad = /font=(itshape|italic)\b/.exec(state.doc)?.[1]
      return { success: true, errors: bad ? [{ file: './main.tex', line: 7, message: `Package caption Error: ${bad} undefined.` }] : [], warnings: [], pageCount: 1 }
    }
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const p = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file', 'edit_file'], planner: 'htn' }),
      input: /** @type {any} */ ({ userMessage: 'italic captions' }),
      ctx,
      model: null,
      charge: async name => steps.push(name),
      generate,
      checkEnv: async () => ({ files: { 'main.tex': state.doc }, mainPath: 'main.tex', compile, pdf: async () => null }),
    })
    await p.execute()
    expect(steps.filter(x => x === 'planner.repair')).to.have.length(2)
    expect(generate.calls[2].prompt).not.to.include('Earlier repair rounds')
    const second = generate.calls[3].prompt
    expect(second).to.include('Earlier repair rounds')
    expect(second).to.include('- \\captionsetup{font=itshape}\n+ \\captionsetup{font=italic}')
    expect(second).to.match(/Failing before: [^\n]*itshape undefined/)
    expect(second).to.match(/Failing after: [^\n]*italic undefined/)
    expect(state.doc).to.include('font=it}')
  })

  it('retries an empty reply that hit the output cap once, with a larger cap', async function () {
    const caps = []
    const generate = async opts => {
      caps.push(opts.maxOutputTokens)
      return caps.length === 1
        ? { text: '', finishReason: 'length', usage: { inputTokens: 10, outputTokens: 24000 } }
        : { text: '<region id="w1">x</region>', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 30000 } }
    }
    const r = await callText({ model: null, system: 's', prompt: 'p', maxOutputTokens: 24000, generate })
    expect(caps).to.deep.equal([24000, 48000])
    expect(r).to.include({ text: '<region id="w1">x</region>', inputTokens: 20, outputTokens: 54000 })
    // a reply with text is not retried
    caps.length = 0
    const ok = async opts => (caps.push(opts.maxOutputTokens), { text: 'fine', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 5 } })
    expect((await callText({ model: null, system: 's', prompt: 'p', maxOutputTokens: 24000, generate: ok })).text).to.equal('fine')
    expect(caps).to.deep.equal([24000])
  })

  it('keeps the first call\'s usage when the larger retry fails', async function () {
    let n = 0
    const generate = async () => {
      if (++n === 1) return { text: '', finishReason: 'length', usage: { inputTokens: 10, outputTokens: 24000 } }
      throw new Error('provider 500')
    }
    const r = await callText({ model: null, system: 's', prompt: 'p', maxOutputTokens: 24000, generate })
    expect(r).to.include({ text: '', inputTokens: 10, outputTokens: 24000 })
  })

  it('lineDiff lists removed and added lines, unchanged ones left out', function () {
    expect(lineDiff('main.tex sec:2', 'a\nb\nc', 'a\nB\nc')).to.equal('main.tex sec:2:\n- b\n+ B')
    expect(lineDiff('x', 'same', 'same')).to.equal('')
  })

  it('undoes a repair that makes the result worse', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'say hello', checks: [{ text: 'hello', kind: 'source_contains', params: { text: 'Hello' } }] }] }),
      '<region id="w1">\nIntro text, revised.\n</region>',
      '<region id="w1">\nBROKEN\n</region>'
    )
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const p = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file'], planner: 'htn' }),
      input: /** @type {any} */ ({ userMessage: 'say hello' }),
      ctx,
      model: null,
      charge: async name => steps.push(name),
      generate,
      checkEnv: async () => ({
        files: { 'main.tex': state.doc },
        mainPath: 'main.tex',
        compile: async () => (state.doc.includes('BROKEN') ? { success: false, errors: [], warnings: [], pageCount: null } : { success: true, errors: [], warnings: [], pageCount: 1 }),
        pdf: async () => null,
      }),
    })
    const out = await p.execute()
    expect(out.reverted).to.equal(true)
    expect(state.doc).to.include('Intro text, revised.').and.not.include('BROKEN')
    expect(steps).to.include('planner.revert')
    // both repairs broke the build: each was undone, and the second was told why
    expect(steps.filter(s => s === 'planner.repair')).to.have.lengthOf(2)
    expect(generate.calls[3].prompt).to.include('made the build worse and was undone')
  })

  it('repairs again when the failures read the same but the compile errors changed (from benchmark runs)', async function () {
    // A6F96BAB (htn-50): no PDF before and after the first repair, so every
    // check said "compile failed"; the errors had changed, the second round never ran
    const run = async (...repairs) => {
      const state = fakeDocUpdater(DOC)
      const steps = []
      const generate = fakeGenerate(
        JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'say hello', checks: [{ text: 'hello', kind: 'source_contains', params: { text: 'Hello' } }] }] }),
        '<region id="w1">\nsubfigure in a cell\n</region>',
        ...repairs
      )
      const ctx = makeCtx()
      ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
      const p = await preparePlan({
        agent: /** @type {any} */ ({ allowedTools: ['read_file'], planner: 'htn' }),
        input: /** @type {any} */ ({ userMessage: 'say hello' }),
        ctx,
        model: null,
        charge: async name => steps.push(name),
        generate,
        checkEnv: async () => ({
          files: { 'main.tex': state.doc },
          mainPath: 'main.tex',
          compile: async () => ({ success: false, errors: [{ file: 'main.tex', line: 3, message: state.doc.includes('subfigure') ? 'subfigure outside float' : 'Misplaced \\noalign' }], warnings: [], pageCount: null }),
          pdf: async () => null,
        }),
      })
      await p.execute()
      return steps.filter(s => s === 'planner.repair').length
    }
    expect(await run('<region id="w1">\nsubcaptionbox in a cell\n</region>')).to.equal(2)
    // the same errors after a repair: no second round
    expect(await run('<region id="w1">\nsubfigure in a cell, again\n</region>')).to.equal(1)
  })

  it('after undoing a bad repair, tries again with what it broke', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:1', intent: 'say hello', checks: [{ text: 'hello', kind: 'source_contains', params: { text: 'Hello' } }] }] }),
      '<region id="w1">\nIntro text, revised.\n</region>',
      '<region id="w1">\nBROKEN\n</region>',
      '<region id="w1">\nHello, intro text.\n</region>'
    )
    const ctx = makeCtx()
    ctx.context.files = [{ path: 'main.tex', docId: 'doc111' }]
    const p = await preparePlan({
      agent: /** @type {any} */ ({ allowedTools: ['read_file'], planner: 'htn' }),
      input: /** @type {any} */ ({ userMessage: 'say hello' }),
      ctx,
      model: null,
      charge: async name => steps.push(name),
      generate,
      checkEnv: async () => ({
        files: { 'main.tex': state.doc },
        mainPath: 'main.tex',
        compile: async () => (state.doc.includes('BROKEN') ? { success: false, errors: [], warnings: [], pageCount: null } : { success: true, errors: [], warnings: [], pageCount: 1 }),
        pdf: async () => null,
      }),
    })
    const out = await p.execute()
    expect(state.doc).to.include('Hello, intro text.')
    expect(out.results.every(r => r.pass)).to.equal(true)
    expect(out.repairs).to.equal(2)
    expect(generate.calls[3].prompt).to.include('compile failed')
  })

  it('treats a region the executor did not write as failed work and repairs it', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:3', intent: 'say goodbye', checks: [] }] }),
      'I could not do it.', // no region block
      '<region id="w1">\nGoodbye.\n</region>'
    )
    const out = await (await plan(state, generate, steps)).execute()
    expect(generate.calls[2].prompt).to.include('the executor returned no text for this region')
    expect(state.doc).to.include('Goodbye.')
    expect(out.results.every(r => r.pass)).to.equal(true)
  })

  it('reports a region still unwritten after repairs as not changed', async function () {
    const state = fakeDocUpdater(DOC)
    const generate = fakeGenerate(JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'par:3', intent: 'say goodbye', checks: [] }] }), 'nothing')
    const out = await (await plan(state, generate, [])).execute()
    expect(out.text).to.include('Changed 0 region(s)')
    expect(out.text).to.include('NOT changed')
    expect(out.results.some(r => r.kind === 'region_written' && !r.pass)).to.equal(true)
  })

  it('plans a follow-up with the conversation it answers', function () {
    const input = /** @type {any} */ ({
      userMessage: 'yes, do that',
      chatHistory: [
        { role: 'user', content: 'what would improve the intro?' },
        { role: 'assistant', content: 'I would add a motivation paragraph.' },
      ],
    })
    const r = requestInConversation(input)
    expect(r).to.include('Assistant: I would add a motivation paragraph.')
    expect(r.endsWith('Current request (do this):\nyes, do that')).to.equal(true)
    expect(requestInConversation(/** @type {any} */ ({ userMessage: 'hi' }))).to.equal('hi')
  })

  it('htn: a feature becomes package tasks, hints in the order and derived checks', async function () {
    const state = fakeDocUpdater(DOC)
    const steps = []
    const generate = fakeGenerate(
      JSON.stringify({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:2', intent: 'add a results table', features: [{ kind: 'table', rows: 3, cols: 2, horizontalRules: 'booktabs' }] }] }),
      '<region id="w1">\n\\section{Methods}\nWe use a filter.\n\\begin{tabular}{cc}\\toprule A&B\\\\ \\midrule 1&2\\\\ 3&4\\\\ \\bottomrule\\end{tabular}\n</region>'
    )
    const p = await plan(state, generate, steps, 'htn', 'add a results table with 3 rows and 2 columns')
    const out = await p.execute()
    const fill = generate.calls[1].prompt
    expect(fill).to.include('- table: rows: 3, cols: 2, horizontalRules: "booktabs"')
    expect(fill).to.include('booktabs rules: \\toprule')
    expect(fill).to.include('loads these packages in the preamble: booktabs')
    expect(state.doc).to.include('\\usepackage{booktabs}')
    expect(out.results.filter(r => r.order === 'w1').map(r => [r.kind, r.pass])).to.deep.equal([
      ['table_dims', true],
      ['source_regex', true],
      ['placement', true],
      ['pdf_fits', true],
    ])
  })

  it('fails a region\'s checks when someone else changed the region, instead of reading its old text', async function () {
    const doc = '\\documentclass{article}\n\\begin{document}\n\\section{A}\nTABLE here.\n\\end{document}'
    const files = [{ path: 'main.tex', docId: 'd1', content: doc }]
    const { orders } = bindOrders(/** @type {any} */ ({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:1', intent: 'x', checks: [{ text: 'has TABLE', kind: 'source_contains', params: { text: 'TABLE' } }], features: [] }] }), files)
    const scope = { regions: [orders[0].region], newFiles: [], wholeFiles: [], log: [], outOfScopeRejections: 0 }
    const env = /** @type {any} */ ({ files: { 'main.tex': doc.replace('TABLE here.', 'gone.') }, mainPath: 'main.tex' })
    const res = await checkOrders(orders, [], env, /** @type {any} */ (scope))
    expect(res).to.have.length(1)
    expect(res[0]).to.include({ pass: false, order: 'w1' })
    expect(res[0].evidence).to.include('changed outside the plan')
  })

  it('fails a region whose constructs cannot compile where they sit, judged with what surrounds the region', async function () {
    // the region is one cell's content; the longtable around it is outside the region
    const doc = '\\documentclass{article}\n\\begin{document}\n\\section{A}\n\\begin{longtable}{p{5cm}}\nx\n\\end{longtable}\n\\end{document}'
    const files = [{ path: 'main.tex', docId: 'd1', content: doc }]
    const { orders } = bindOrders(/** @type {any} */ ({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:1', intent: 'x', checks: [], features: [] }] }), files)
    const scope = { regions: [orders[0].region], newFiles: [], wholeFiles: [], log: [], outOfScopeRejections: 0 }
    const edited = doc.replace('\nx\n', '\nx \\captionof{figure}{A}\n')
    orders[0].region.text = edited.slice(orders[0].region.from, orders[0].region.to + edited.length - doc.length)
    orders[0].region.to += edited.length - doc.length
    const env = /** @type {any} */ ({ files: { 'main.tex': edited }, mainPath: 'main.tex', compile: async () => ({ success: true, errors: [], warnings: [] }) })
    const res = await checkOrders(orders, [], env, /** @type {any} */ (scope))
    const placement = res.find(r => r.kind === 'placement')
    expect(placement).to.include({ pass: false, order: 'w1' })
    expect(placement.evidence).to.include('\\captionof inside \\begin{longtable}').and.include('\\refstepcounter')
  })

  it('fails an order whose new lines stick out of the text, not for what was there before (from benchmark runs)', async function () {
    // B3AD614A: a table 207pt too wide passed, the plan asked for no overflow check
    const doc = '\\documentclass{article}\n\\begin{document}\n\\section{A}\nold wide line\nx\n\\section{B}\nother\n\\end{document}'
    const run = async typesetting => {
      const files = [{ path: 'main.tex', docId: 'd1', content: doc }]
      const { orders } = bindOrders(/** @type {any} */ ({ orders: [{ id: 'w1', path: 'main.tex', anchor: 'sec:1', intent: 'x', checks: [], features: [] }] }), files)
      const scope = { regions: [orders[0].region], newFiles: [], wholeFiles: [], log: [], outOfScopeRejections: 0 }
      const edited = doc.replace('\nx\n', '\nnew table\n')
      orders[0].region.to += edited.length - doc.length
      orders[0].region.text = edited.slice(orders[0].region.from, orders[0].region.to)
      const env = /** @type {any} */ ({ files: { 'main.tex': edited }, mainPath: 'main.tex', compile: async () => ({ success: true, errors: [], warnings: [], typesetting }) })
      return (await checkOrders(orders, [], env, /** @type {any} */ (scope))).find(r => r.kind === 'pdf_fits')
    }
    const box = (pt, line, file = './main.tex') => ({ message: `Overfull \\hbox (${pt}pt too wide) in alignment at lines ${line}--${line}`, file })
    expect(await run([box(207.6, 5)])).to.include({ pass: false, order: 'w1' })
    expect((await run([box(207.6, 5)])).evidence).to.include('207.6pt')
    // a few points, the old line, another section, another file
    for (const t of [box(3.8, 5), box(207.6, 4), box(207.6, 7), box(207.6, 5, './other.tex')]) expect((await run([t])).pass).to.equal(true)
  })
})

