// @ts-check
import { expect } from 'chai'
import { describeRequest, runPlanner } from '../../../app/js/planner/index.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

const DOC = '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nIntro text.\n\n\\section{Methods}\nWe use a filter.\n\n\\section{End}\nBye.\n\\end{document}'

/**
 * Run a plan against an in-memory project: `replies` are the LLM's, in order;
 * `compile` gets the project's files and returns what differs from a clean build.
 */
async function run(files, replies, { compile = (/** @type {Record<string, string>} */ _) => ({}), meanwhile = (/** @type {Record<string, string>} */ _) => {}, input = {} } = {}) {
  const docs = { ...files }
  stubFetch(async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : {}
    const [, path] = /\/doc\/([^/]+)/.exec(decodeURIComponent(String(url))) ?? []
    if (String(url).endsWith('agent-replace')) {
      const id = String(path)
      if (!docs[id].startsWith(body.old_text, body.pos)) return fakeResponse(404, {})
      docs[id] = docs[id].slice(0, body.pos) + body.new_text + docs[id].slice(body.pos + body.old_text.length)
      return fakeResponse(204)
    }
    if (String(url).endsWith('create-file')) {
      docs[body.path] = body.content
      return fakeResponse(200, { path: body.path, docId: body.path })
    }
    if (String(url).endsWith('delete-file')) delete docs[body.path]
    if (String(url).endsWith('move-file')) return fakeResponse(200)
    return path in docs ? fakeResponse(200, { lines: docs[path].split('\n') }) : fakeResponse(200)
  })
  const ctx = /** @type {any} */ (makeCtx())
  ctx.context.files = Object.keys(files).map(path => ({ path, docId: path }))
  const prompts = []
  const steps = []
  const reply = await runPlanner({
    input: /** @type {any} */ ({ userMessage: 'do it', ...input }),
    ctx,
    features: 50,
    llm: {
      model: null,
      generate: async ({ prompt }) => {
        prompts.push(prompt)
        if (prompts.length === 2) meanwhile(docs)
        const r = replies[prompts.length - 1]
        return { text: typeof r === 'string' ? r : JSON.stringify(r), usage: { inputTokens: 1, outputTokens: 1 } }
      },
    },
    record: async name => void steps.push(name),
    build: { compile: async () => /** @type {any} */ ({ success: true, errors: [], warnings: [], typesetting: [], pageCount: 1, ...compile(docs) }), pdf: async () => null },
  })
  return { docs, reply, prompts, steps }
}
const order = (id, anchor, more = {}) => ({ id, path: 'main.tex', anchor, intent: `write ${id}`, ...more })
const region = (id, text) => `<region id="${id}">\n${text}\n</region>`

describe('planner', function () {
  afterEach(restoreFetch)

  it('plans, loads packages, writes the region in one call and stops when all is well', async function () {
    const { docs, reply, prompts, steps } = await run({ 'main.tex': DOC }, [
      { orders: [order('w1', 'sec:2', { features: [{ kind: 'table', rowColors: true }], checks: [{ kind: 'paragraph_count', params: { min: 1 } }] })] },
      region('w1', '\\section{Methods}\nNew text. \\toprule'),
    ])
    expect(docs['main.tex']).to.equal(DOC.replace('{article}\n', '{article}\n\\usepackage[table]{xcolor}\n\\usepackage{booktabs}\n').replace('We use a filter.', 'New text. \\toprule'))
    expect(steps).to.deep.equal(['plan', 'write', 'summary'])
    expect(reply).to.include('main.tex sec:2: write w1').and.include('checks pass')
    // the executor sees the package that code loaded, its region, and how to build the feature
    expect(prompts[1]).to.include('\\usepackage[table]{xcolor}').and.include('%%>>> BEGIN w1\n\\section{Methods}').and.include('\\rowcolors{').and.include('at least 1 text paragraph')
  })

  it('gives a new document the packages and class options of the plan once it is written', async function () {
    const { docs } = await run({}, [
      { orders: [order('w1', 'new')], tasks: [['use-package', 'geometry', 'margin=2cm'], ['use-class-option', 'twoside']] },
      region('w1', '\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}'),
    ])
    expect(docs['main.tex']).to.include('\\documentclass[twoside]{article}\n\\usepackage[margin=2cm]{geometry}')
  })

  it('repairs the preamble of the document the reply names', async function () {
    const { docs } = await run(
      { 'a.tex': DOC, 'b.tex': DOC },
      [{ orders: [{ ...order('w1', 'par:1'), path: 'b.tex' }] }, region('w1', '\\foo'), region('preamble:b.tex', '\\documentclass{article}\n\\newcommand{\\foo}{x}')],
      { compile: d => (d['b.tex'].includes('\\newcommand') ? {} : { success: false, errors: [{ message: 'Undefined control sequence.', file: 'b.tex', line: 4 }] }) }
    )
    expect(docs['b.tex']).to.include('\\newcommand{\\foo}{x}')
    expect(docs['a.tex']).to.equal(DOC)
  })

  it('sends a plan that does not fit back once, then leaves the request to the agent', async function () {
    const bad = { orders: [order('w1', 'sec:9')] }
    const fixed = await run({ 'main.tex': DOC }, [bad, { orders: [order('w1', 'par:1')] }, region('w1', 'Hi.')])
    expect(fixed.prompts[1]).to.include('these anchors do not exist: main.tex sec:9')
    expect(fixed.docs['main.tex']).to.include('Hi.')
    restoreFetch()
    const { reply, docs } = await run({ 'main.tex': DOC }, [bad, bad])
    expect(reply).to.equal(null)
    expect(docs['main.tex']).to.equal(DOC)
  })

  it('merges an order inside another one', async function () {
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2'), order('w2', 'sec:2')] }, region('w2', 'x')])
    expect(prompts[1]).to.include('Also, in its part par:2: write w1').and.not.include('id="w1"')
  })

  it('repairs with the failures, also in the preamble', async function () {
    const { docs, prompts, reply } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'par:2')] }, region('w1', '\\oops'), region('preamble:main.tex', '\\documentclass{article}\n\\newcommand{\\oops}{!}')],
      { compile: d => (d['main.tex'].includes('newcommand') ? {} : { errors: [{ message: 'Undefined control sequence.', line: 7 }] }) }
    )
    expect(prompts[2]).to.include('compile error: Undefined control sequence. at main.tex:7: \\oops').and.include('%%>>> BEGIN preamble')
    expect(prompts[1]).to.not.include('BEGIN preamble')
    expect(docs['main.tex']).to.include('\\newcommand{\\oops}{!}\n\\begin{document}')
    expect(reply).to.include('after 1 repair')
  })

  it('undoes a repair that made things worse and tells the next one', async function () {
    const { docs, prompts, reply } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'par:2', { checks: [{ kind: 'source_contains', params: { text: 'good' } }] })] }, region('w1', 'fair'), region('w1', 'broken'), region('w1', 'broken')],
      { compile: d => (d['main.tex'].includes('broken') ? { success: false, pageCount: null, errors: [{ message: 'Emergency stop.' }] } : {}) }
    )
    expect(prompts[3]).to.include('was undone').and.include('Emergency stop.').and.include('\nfair\n')
    expect(docs['main.tex']).to.include('\nfair\n').and.not.include('broken')
    expect(reply).to.include('Still failing:').and.include('must contain the exact text "good"')
  })

  it('reports a region the executor did not write, and stops when a repair changes nothing', async function () {
    const { reply, prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, 'sorry', 'sorry'])
    expect(prompts).to.have.lengthOf(3)
    expect(reply).to.include('w1: the region was not written')
  })

  it('keeps what others edit elsewhere, and never overwrites their text', async function () {
    const plan = { orders: [order('w1', 'par:2')] }
    const elsewhere = await run({ 'main.tex': DOC }, [plan, region('w1', 'Ours.')], { meanwhile: d => (d['main.tex'] = d['main.tex'].replace('Intro text.', 'Intro text, longer now.')) })
    expect(elsewhere.docs['main.tex']).to.include('longer now.').and.include('Ours.')
    restoreFetch()
    const same = await run({ 'main.tex': DOC }, [plan, region('w1', 'Ours.')], { meanwhile: d => (d['main.tex'] = d['main.tex'].replace('We use a filter.', 'Theirs.')) })
    expect(same.docs['main.tex']).to.include('Theirs.').and.not.include('Ours.')
    expect(same.reply).to.include('someone else changed this text')
  })

  it('fills an empty body once, whatever document lines and packages come with it', async function () {
    const { docs } = await run({ 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\end{document}' }, [
      { orders: [order('w1', 'body')] },
      region('w1', '\\begin{document}\n\\usepackage{tikz}\nHello\n\\end{document}'),
    ])
    expect(docs['main.tex']).to.equal('\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}\nHello\n\\end{document}')
  })

  it('creates files, adds entries to a bibliography that exists, and follows renames', async function () {
    const main = DOC.replace('Bye.', 'Bye.\\input{old}\\bibliography{refs}')
    const { docs } = await run({ 'main.tex': main, 'refs.bib': '@book{a,}', 'old.tex': 'old' }, [
      { orders: [{ id: 'w1', path: 'new.tex', anchor: 'new', intent: 'x' }], bibEntries: { b: '@book{b,}', a: '@book{a,}' }, tasks: [['rename-file', 'old.tex', 'older.tex']] },
      region('w1', 'New file.'),
    ])
    expect(docs['new.tex']).to.equal('New file.\n')
    expect(docs['refs.bib']).to.equal('@book{a,}\n\n@book{b,}\n')
    expect(docs['main.tex']).to.include('\\input{older}')
  })

  it('asks for a bibliography when entries have nowhere to go', async function () {
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: '@book{k,}' } }, { orders: [order('w1', 'par:1')] }, region('w1', 'x')])
    expect(prompts[1]).to.include('(add-entry k) cannot be done').and.include('(bib-takes k)')
  })

  it('reads a follow-up with the conversation and the selection', function () {
    const text = describeRequest(/** @type {any} */ ({ userMessage: 'yes', chatHistory: [{ role: 'assistant', content: 'Shall I?' }], selection: { docId: 'doc111', fromLine: 1, toLine: 3 } }), /** @type {any} */ (makeCtx()))
    expect(text).to.equal('Earlier in this conversation (context only; it is already done):\nAssistant: Shall I?\n\nCurrent request (do this):\nyes\n(The user selected main.tex lines 2-4.)')
    expect(describeRequest(/** @type {any} */ ({ userMessage: 'hi' }), /** @type {any} */ (makeCtx()))).to.equal('hi')
  })
})
