// @ts-check
import { expect } from 'chai'
import { describeRequest, runPlanner } from '../../../app/js/planner/index.js'
import { Draft } from '../../../app/js/planner/draft.js'
import { planSystem, planWire } from '../../../app/js/planner/plan.js'
import { Turns } from '../../../app/js/planner/turns.js'
import { Writer } from '../../../app/js/planner/writer.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

const DOC = '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nIntro text.\n\n\\section{Methods}\nWe use a filter.\n\n\\section{End}\nBye.\n\\end{document}'

/**
 * Run a plan against an in-memory project: `replies` are the LLM's, in order.
 * An object is a plan the planner submits, or the tool calls in `calls`, and a
 * string is text; the last reply repeats. What the planner is told after a plan
 * is its answer, unless `after` has others. With `readAll` it has read every
 * file before. `compile` gets the project's files and returns what differs from
 * a clean build.
 */
/** A plan as submit_plan takes it (plan.js planWire). */
const toWire = p => ({
  ...p,
  orders: p.orders?.map(o => ({ ...o, features: o.features?.map(({ kind, ...slots }) => ({ kind, slots: Object.entries(slots).map(([name, value]) => ({ name, value })) })) })),
  bibEntries: Object.entries(p.bibEntries ?? {}).map(([key, entry]) => ({ key, entry })),
})

async function run(files, replies, { compile = (/** @type {Record<string, string>} */ _) => ({}), meanwhile = (/** @type {Record<string, string>} */ _) => {}, input = {}, readAll = true, after = /** @type {any[]} */ ([]), replyByCode = false, soloWhenEmpty = false } = {}) {
  const docs = { ...files }
  stubFetch(async (url, opts) => {
    const body = opts?.body ? JSON.parse(opts.body) : {}
    const [, path] = /\/doc\/(.+?)(?:\/(?:peek|agent-replace))?$/.exec(decodeURIComponent(String(url))) ?? []
    if (String(url).endsWith('agent-replace')) {
      const id = String(path)
      // like document-updater: empty old text only fills an empty document
      if (body.old_text === '' && (body.pos !== 0 || docs[id])) return fakeResponse(400, {})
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
  const results = []
  const usage = { inputTokens: 1, outputTokens: 1 }
  let toRead = readAll ? Object.keys(files) : []
  const callTools = async (tools, calls) => {
    // a plan is written as the code reads it, and sent as submit_plan takes it
    const toolCalls = calls.map(([toolName, input], i) => ({ toolCallId: `${prompts.length}-${toolName}-${i}`, toolName, input: toolName === 'submit_plan' ? toWire(input) : input }))
    const toolResults = []
    for (const c of toolCalls) toolResults.push({ ...c, output: await tools[c.toolName].execute(c.input, { toolCallId: c.toolCallId }) })
    return { toolCalls, toolResults, usage }
  }
  const reply = await runPlanner({
    input: /** @type {any} */ ({ userMessage: 'do it', ...input }),
    ctx,
    features: 50,
    toolNames: ['read_file', 'ask_question'],
    writers: { tools: ['read_file', 'grep', 'get_outline'] },
    recordStep: async step => void steps.push(step.name),
    llm: {
      model: null,
      abortSignal: new AbortController().signal,
      generate: async ({ messages, tools }) => {
        const said = messages.slice(1).flatMap(m => (typeof m.content === 'string' ? m.content : m.content.map(c => c.output?.value ?? '')))
        const told = said.findLastIndex(t => typeof t === 'string' && t.startsWith('Your plan was carried out'))
        if (tools.submit_plan && told !== -1) {
          if (told === said.length - 1) results.push(said[told])
          const next = after.shift() ?? said[told]
          return typeof next === 'string' ? { text: next, usage } : await callTools(tools, next.calls)
        }
        if (toRead.length) {
          const calls = toRead.map(path => ['read_file', { path }])
          toRead = []
          return await callTools(tools, calls)
        }
        prompts.push(said.join('\n'))
        if (prompts.length === 2) meanwhile(docs)
        const r = replies[prompts.length - 1] ?? replies.at(-1)
        return typeof r === 'string' ? { text: r, usage } : await callTools(tools, r.calls ?? [['submit_plan', { items: (r.orders ?? []).map(o => ({ item: `item of ${o.id}`, by: [o.id] })), ...r }]])
      },
    },
    record: async name => void steps.push(name),
    replyByCode,
    soloWhenEmpty,
    build: { compile: async () => /** @type {any} */ ({ success: true, errors: [], warnings: [], typesetting: [], pageCount: 1, ...compile(docs) }), pdf: async () => null },
  })
  return { docs, reply, prompts, steps, ctx, results }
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
    expect(steps).to.deep.equal(['planner.plan', 'planner.plan', 'hddl', 'planner.write', 'check', 'summary', 'planner.plan'])
    expect(reply).to.include('every fact was tested')
    // the writer sees the package that code loaded, its region, and how to build the feature
    expect(prompts[1]).to.include('\\usepackage[table]{xcolor}').and.include('%%>>> BEGIN w1\n\\section{Methods}').and.include('\\rowcolors{').and.include('at least 1 text paragraph')
  })

  it('gives a new document the packages and class options of the plan once it is written', async function () {
    const { docs } = await run({}, [
      { orders: [order('w1', 'new')], tasks: [['use-package', 'geometry', 'margin=2cm'], ['use-class-option', 'twoside']] },
      region('w1', '\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}'),
    ])
    expect(docs['main.tex']).to.include('\\documentclass[twoside]{article}\n\\usepackage[margin=2cm]{geometry}')
  })

  it('loads no package for what the project used without loading it', async function () {
    const write = async (project, text) => (await run({ 'main.tex': project }, [{ orders: [order('w1', 'par:1')] }, region('w1', text)], { replyByCode: true })).docs['main.tex']
    // the class of the project has \citet, and nothing shows it
    const own = DOC.replace('{article}', '{ourthesis}').replace('We use a filter.', 'We use a filter \\citet{a}.')
    expect(await write(own, 'New text \\citet{a}.')).to.not.include('natbib')
    expect(await write(own, 'New text \\citet{a}. \\toprule')).to.include('{booktabs}').and.not.include('natbib')
    expect(await write(DOC, 'New text \\citet{a}.')).to.include('{natbib}')
  })

  it('loads no package over a command another file of the project defines, unless LaTeX does not find it', async function () {
    const project = { 'main.tex': DOC.replace('{article}', '{article}\\input{macros}').replace('We use a filter.', 'We use \\unit{m}.'), 'macros.tex': '\\newcommand{\\unit}[1]{#1}' }
    const write = compile => run(project, [{ orders: [order('w1', 'par:2')] }, region('w1', 'Now \\unit{m}.')], { replyByCode: true, compile })
    expect((await write(() => ({}))).docs['main.tex']).to.include('Now \\unit{m}.').and.not.include('siunitx')
    restoreFetch()
    const lost = await write(d => ({ errors: d['main.tex'].includes('siunitx') ? [] : [{ message: 'Undefined control sequence.', file: './main.tex', line: 7, content: 'l.7 Now \\unit\n               {m}.' }] }))
    expect(lost.docs['main.tex']).to.include('{siunitx}')
    restoreFetch()
    // another command of that line is the unknown one
    const typo = await run(project, [{ orders: [order('w1', 'par:2')] }, region('w1', 'Now \\unit{m}\\typo.'), region('w1', 'Now \\unit{m}.')], {
      replyByCode: true,
      compile: d => ({ errors: d['main.tex'].includes('typo') ? [{ message: 'Undefined control sequence.', file: './main.tex', line: 7, content: 'l.7 Now \\unit{m}\\typo\n               .' }] : [] }),
    })
    expect(typo.docs['main.tex']).to.include('Now \\unit{m}.').and.not.include('siunitx')
    expect(lost.steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
  })

  describe('a compile error', function () {
    const doc = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}`
    const error = message => ({ success: false, errors: [{ message, file: 'main.tex', line: 3 }] })
    const writes = steps => steps.filter(s => s === 'planner.write').length

    it('is repaired by code: a repair that does not help is undone and the next one tried', async function () {
      // two repairs fit "extra }": \protect, which is wrong here, and the brackets
      const text = '\\foo[x\\rule[1pt]]'
      const { docs, steps } = await run({}, [{ orders: [order('w1', 'new')] }, region('w1', doc(text))], { compile: d => (d['main.tex'].includes('[{x') ? {} : error('Argument of \\foo has an extra }.')) })
      expect(docs['main.tex']).to.include('\\foo[{x\\rule[1pt]}]')
      expect(writes(steps)).to.equal(1)
    })

    it('goes to the writer, with the text as it was, when the repair did not help', async function () {
      const { docs, prompts, steps } = await run(
        {},
        [{ orders: [order('w1', 'new')] }, region('w1', doc('\\foo[x\\rule[1pt]]')), region('w1', doc('\\bar'))],
        { compile: d => (d['main.tex'].includes('\\bar') ? {} : error('Argument of \\foo has an extra }.')) }
      )
      expect(docs['main.tex']).to.include('\\bar')
      expect(writes(steps)).to.equal(2)
      expect(prompts.at(-1)).to.include('has an extra }').and.not.include('Your last attempt was undone')
    })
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

  it('sends a plan that does not fit back, and leaves the request to the agent when none does', async function () {
    const bad = { orders: [order('w1', 'sec:9')] }
    const fixed = await run({ 'main.tex': DOC }, [bad, { orders: [order('w1', 'par:1')] }, region('w1', 'Hi.')])
    expect(fixed.prompts[1]).to.include('these anchors do not exist: main.tex sec:9')
    expect(fixed.docs['main.tex']).to.include('Hi.')
    restoreFetch()
    const { reply, docs, steps } = await run({ 'main.tex': DOC }, [bad])
    expect(reply).to.equal(null)
    expect(steps).to.have.lengthOf(15)
    expect(docs['main.tex']).to.equal(DOC)
  })

  it('sends back a plan whose bibliography entry is cut off, before code inserts it', async function () {
    const cut = { orders: [order('w1', 'par:1')], bibEntries: { g: '@book{g, author = {George Gr{\\"' } }
    const whole = { orders: [order('w1', 'par:1')], bibEntries: { g: '@book{g, author = {George Gr{\\"a}tzer}}' } }
    const { prompts } = await run({ 'main.tex': DOC }, [cut, whole, region('w1', 'Hi.')])
    expect(prompts[1]).to.include('the entry of g is cut off, its braces do not close')
  })

  it('tells the planner the size of a table it reads', async function () {
    const doc = DOC.replace('We use a filter.', '\\begin{table}\n\\begin{tabular}{lcc}\n\\hline\nA & B & C \\\\\n\\hline\n1 & 2 & 3 \\\\\n4 & 5 & 6 \\\\\n7 & 8 & 9 \\\\\n\\hline\n\\end{tabular}\n\\end{table}')
    const { prompts } = await run({ 'main.tex': doc }, [{ calls: [['read_file', { path: 'main.tex' }]] }, 'ok'], { readAll: false })
    expect(prompts[1]).to.include('(4 rows, the header included, × 3 columns)')
  })

  it('starts from a map, and may only order what it has read', async function () {
    const plan = { orders: [order('w1', 'par:2')] }
    const { prompts, docs } = await run({ 'main.tex': DOC }, [plan, { calls: [['read_file', { path: 'main.tex', fromLine: 6, toLine: 8 }]] }, plan, region('w1', 'Hi.')], { readAll: false })
    expect(prompts[0]).to.match(/main\.tex \(\d+ lines, \d+ characters\)\n {2}file .*\n {2}preamble .*\n {2}body .*\n {2}sec:1 +lines 3-5 +Intro/).and.not.include('We use a filter.')
    expect(prompts[1]).to.include('read these regions first: main.tex par:2 (lines 7-7)')
    // the writer is told every file and its size, and has no list_files
    expect(prompts[3]).to.match(/Files of the project, as they are now:\n- main\.tex \(\d+ lines, \d+ characters\)/)
    expect(prompts[2]).to.include('7: We use a filter.').and.match(/Regions in these lines:\n {2}par:2 +lines 7-7/).and.not.include('Intro text.')
    expect(docs['main.tex']).to.include('Hi.')
  })

  it('does not count a read that failed, nor part of a region', async function () {
    const calls = { calls: [['read_file', { path: 'main.tex', fromLine: 9, toLine: 6 }], ['read_file', { path: 'main.tex', fromLine: 6, toLine: 6 }]] }
    const { prompts } = await run({ 'main.tex': DOC }, [calls, { orders: [order('w1', 'sec:2')] }, 'I cannot.'], { readAll: false })
    expect(prompts[2]).to.include('read these regions first: main.tex sec:2 (lines 6-8)')
  })

  it('reads the project as it was when planning began, like the ids', async function () {
    const { prompts, docs, reply } = await run(
      { 'main.tex': DOC },
      [{ calls: [['read_file', { path: 'main.tex' }]] }, { calls: [['read_file', { path: 'main.tex' }]] }, { orders: [order('w1', 'par:2')] }, region('w1', 'Ours.')],
      { readAll: false, meanwhile: d => (d['main.tex'] = d['main.tex'].replace('Intro text.', 'New first.\n\nIntro text.')) }
    )
    // the second read is after the edit
    expect(prompts[2].match(/7: We use a filter\./g)).to.have.lengthOf(2)
    expect(docs['main.tex']).to.include('New first.').and.include('Ours.').and.not.include('We use a filter.')
    expect(reply).to.include('every fact was tested')
  })

  it('reads lines that a collaborator has removed meanwhile', async function () {
    const read = { calls: [['read_file', { path: 'main.tex', fromLine: 7, toLine: 7 }]] }
    const { prompts } = await run({ 'main.tex': DOC }, [read, read, 'ok'], { readAll: false, meanwhile: d => (d['main.tex'] = 'short') })
    expect(prompts[2].match(/7: We use a filter\./g)).to.have.lengthOf(2)
  })

  it('shows the selection, which is then read', async function () {
    const { prompts, docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, region('w1', 'Hi.')], { readAll: false, input: { selection: { docId: 'main.tex', fromLine: 6, toLine: 6 } } })
    expect(prompts[0]).to.include('Selected text, main.tex:\n7: We use a filter.').and.include('par:2')
    expect(docs['main.tex']).to.include('Hi.')
  })

  it('answers without a plan, or asks the user', async function () {
    const answer = await run({ 'main.tex': DOC }, ['It describes a filter.'])
    expect(answer.reply).to.equal('It describes a filter.')
    expect(answer.docs['main.tex']).to.equal(DOC)
    restoreFetch()
    const questions = [{ question: 'Which one?', options: [{ label: 'A' }, { label: 'B' }] }]
    const asked = await run({ 'main.tex': DOC }, [{ calls: [['ask_question', { questions }]] }])
    expect(asked.reply).to.include('Which one?')
    expect(asked.ctx.pendingQuestion.questions).to.equal(questions)
    restoreFetch()
    // a plan next to the question waits for the answer
    const both = await run({ 'main.tex': DOC }, [{ calls: [['submit_plan', { orders: [order('w1', 'par:2')] }], ['ask_question', { questions }]] }, region('w1', 'Hi.')])
    expect(both.reply).to.include('Which one?')
    expect(both.docs['main.tex']).to.equal(DOC)
  })

  it('says what is wrong with a plan that is malformed or changes nothing', async function () {
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [{ id: 'w1' }] }, { orders: [] }, 'Nothing to do.'])
    expect(prompts[1]).to.include('Rejected: orders.0.path')
    expect(prompts[2]).to.include('it changes nothing')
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
    expect(reply).to.include('every fact was tested')
  })

  it('undoes a fix that made things worse and tells the next one', async function () {
    const { docs, prompts, reply } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'par:2', { checks: [{ kind: 'source_contains', params: { text: 'good' } }] })] }, region('w1', 'fair'), region('w1', 'broken'), region('w1', 'broken')],
      { compile: d => (d['main.tex'].includes('broken') ? { success: false, pageCount: null, errors: [{ message: 'Emergency stop.' }] } : {}) }
    )
    expect(prompts[3]).to.include('was undone').and.include('Emergency stop.').and.include('\nfair\n')
    expect(docs['main.tex']).to.include('\nfair\n').and.not.include('broken')
    expect(reply).to.include('must contain the exact text "good"')
  })

  it('reports a region the writer did not write, and stops when a fix changes nothing', async function () {
    const { reply, prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, 'sorry', 'sorry'])
    expect(prompts).to.have.lengthOf(3)
    expect(reply).to.include('w1: the region must change, and is as it was')
  })

  it('scales a figure that is too high, and gives it to the writer when that breaks the project', async function () {
    const figure = '\\begin{figure}[t]\n\\begin{tabular}{l}a\\end{tabular}\n\\caption{C}\n\\end{figure}'
    const tall = d => ({ warnings: [{ message: `Float too large for page by 99.0pt on input line ${d['main.tex'].split('\n').findIndex(l => l === '\\end{figure}') + 1}.`, file: './main.tex' }] })
    const plan = { orders: [order('w1', 'par:2')] }
    const good = await run({ 'main.tex': DOC }, [plan, region('w1', figure)], { compile: d => (d['main.tex'].includes('max totalheight') ? {} : tall(d)) })
    expect(good.docs['main.tex']).to.include('\\begin{figure}[t]\n\\begin{adjustbox}{minipage=\\linewidth,max totalheight=.98\\textheight,center}\n\\begin{tabular}{l}a').and.include('\\caption{C}\n\\end{adjustbox}\n\\end{figure}').and.include('\\usepackage{adjustbox}')
    expect(good.steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    restoreFetch()
    const broken = { success: false, pageCount: null, errors: [{ message: 'Missing } inserted.' }] }
    const bad = await run({ 'main.tex': DOC }, [plan, region('w1', figure), region('w1', 'Split.')], { compile: d => (d['main.tex'].includes('max totalheight') ? broken : d['main.tex'].includes('figure') ? tall(d) : {}) })
    expect(bad.docs['main.tex']).to.include('\nSplit.\n').and.not.include('adjustbox}{minipage')
    restoreFetch()
    // the scaling that failed is not one of the two fixes
    const asked = { orders: [order('w1', 'par:2', { checks: [{ kind: 'source_contains', params: { text: 'asked' } }] })] }
    const late = await run({ 'main.tex': DOC }, [asked, region('w1', 'x'), region('w1', `${figure}\nasked`), region('w1', 'Split, asked.')], {
      compile: d => (d['main.tex'].includes('max totalheight') ? broken : d['main.tex'].includes('figure') ? tall(d) : {}),
    })
    expect(late.docs['main.tex']).to.include('\nSplit, asked.\n')
  })

  it('lets a table that is too high go on on the next page; else scales it; else asks the writer', async function () {
    const table = '\\begin{table}[t]\n\\centering\n\\caption{C}\\label{t}\n\\begin{tabular}{ll}\n\\toprule\na & b \\\\\n\\midrule\nc & d \\\\\n\\bottomrule\n\\end{tabular}\n\\end{table}'
    const tall = d => ({ warnings: [{ message: `Float too large for page by 99.0pt on input line ${d['main.tex'].split('\n').findIndex(l => l === '\\end{table}') + 1}.`, file: './main.tex' }] })
    const broken = { success: false, pageCount: null, errors: [{ message: 'longtable not in 1-column mode.' }] }
    const attempt = async (...fail) => {
      const tried = []
      const { docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, region('w1', table), region('w1', 'Split.')], {
        compile: d => {
          const way = ['longtable}{', 'max totalheight', '\\end{table}'].findIndex(x => d['main.tex'].includes(x))
          tried.push(way)
          return fail.includes(way) ? broken : way === 2 ? tall(d) : {}
        },
      })
      restoreFetch()
      return { tried, text: docs['main.tex'] }
    }
    const first = await attempt()
    expect(first.tried).to.deep.equal([2, 0])
    expect(first.text).to.include('{\\begin{longtable}{ll}\n\\caption{C}\\label{t}\\\\\n\\toprule\na & b \\\\\n\\midrule\n\\endfirsthead\n\\toprule\na & b \\\\\n\\midrule\n\\endhead\nc & d').and.include('\\usepackage{longtable}')
    const second = await attempt(0)
    expect(second.tried).to.deep.equal([2, 0, 1])
    expect(second.text).to.include('\\end{adjustbox}\n\\end{table}').and.not.include('longtable')
    const third = await attempt(0, 1)
    expect(third.tried).to.deep.equal([2, 0, 1, -1])
    expect(third.text).to.include('\nSplit.\n').and.not.include('adjustbox')
  })

  it('does not give up after two fixes while the project does not compile', async function () {
    const compile = d => (d['main.tex'].includes('good') ? {} : { success: false, pageCount: null, errors: [{ message: d['main.tex'].match(/bad\d/)?.[0] ?? 'Bad.' }] })
    const attempt = async texts => {
      const { docs, steps } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, ...texts.map(t => region('w1', t))], { compile })
      restoreFetch()
      return { good: docs['main.tex'].includes('\ngood\n'), writes: steps.filter(s => s === 'planner.write').length }
    }
    // the fifth fix still counts, and is the last
    expect(await attempt(['bad0', 'bad1', 'bad2', 'bad3', 'bad4', 'good'])).to.deep.equal({ good: true, writes: 6 })
    expect(await attempt(['bad0', 'bad1', 'bad2', 'bad3', 'bad4', 'bad5', 'good'])).to.deep.equal({ good: false, writes: 6 })
    // a fix that leaves the same errors gets one more try, not two
    expect(await attempt(['bad1', 'bad1 again', 'good'])).to.deep.equal({ good: true, writes: 3 })
    expect(await attempt(['bad1', 'bad1 again', 'bad1 still', 'good'])).to.deep.equal({ good: false, writes: 3 })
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

  it('sets the page of a new document only, and only where its writer does not', async function () {
    const write = async (main, preamble) => {
      const { docs } = await run({ 'main.tex': main }, [{ orders: [order('w1', 'file')] }, region('w1', `\\documentclass{article}\n${preamble}\\begin{document}\nHi.\n\\end{document}`)])
      restoreFetch()
      return docs['main.tex']
    }
    const empty = '\\documentclass{article}\n\\begin{document}\n\\end{document}'
    for (const bare of [empty, empty.replace('{article}', '[\n12pt\n]{article}')]) expect(await write(bare, '')).to.include('\\usepackage[margin=1in]{geometry}')
    expect(await write(empty, '\\usepackage[margin=2cm]{geometry}\n')).to.not.include('1in')
    // nor where the plan does
    const { docs } = await run({ 'main.tex': empty }, [{ orders: [order('w1', 'body')], tasks: [['use-package', 'geometry', 'margin=3cm']] }, region('w1', '\\begin{document}\nHi.\n\\end{document}')])
    expect(docs['main.tex']).to.include('[margin=3cm]{geometry}').and.not.include('1in')
    restoreFetch()
    const template = line => empty.replace('\n', `\n${line}\n`)
    for (const own of [DOC, template('\\usepackage{lmodern}'), template('\\RequirePackage{lmodern}'), template('\\pagestyle{empty}')]) expect(await write(own, ''), own).to.not.include('geometry')
  })

  it('fills an empty body once, whatever document lines and packages come with it', async function () {
    const { docs } = await run({ 'main.tex': '\\documentclass{article}\n\\begin{document}\n\\end{document}' }, [
      { orders: [order('w1', 'body')] },
      region('w1', '\\begin{document}\n\\usepackage{tikz}\nHello\n\\end{document}'),
    ])
    expect(docs['main.tex']).to.equal('\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage[margin=1in]{geometry}\n\\begin{document}\nHello\n\\end{document}')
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

  it('inserts between two regions, and writes only the new text', async function () {
    const { docs, prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'after:sec:2'), order('w2', 'after:par:1'), order('w3', 'after:body')] }, region('w1', '\\section{New}\nText.') + region('w2', 'Second.') + region('w3', 'Last.')])
    expect(docs['main.tex']).to.equal(DOC.replace('Intro text.\n', 'Intro text.\n\nSecond.\n').replace('\\section{End}', '\\section{New}\nText.\n\n\\section{End}').replace('Bye.\n', 'Bye.\n\nLast.\n'))
    expect(prompts[1]).to.include('%%>>> BEGIN w1\n\n%%<<< END w1')
  })

  it('inserts next to a region that is also written, and repairs what it inserted', async function () {
    const { docs } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'after:sec:2'), order('w2', 'sec:3'), order('w3', 'sec:2')] }, region('w1', '\\bad') + region('w2', '\\section{End}\nCiao.') + region('w3', '\\section{Methods}\nNew.'), region('w1', 'Good.')],
      { compile: d => (d['main.tex'].includes('\\bad') ? { errors: [{ message: 'Undefined control sequence.' }] } : {}) }
    )
    expect(docs['main.tex']).to.include('\\section{Methods}\nNew.\n\nGood.\n\n\\section{End}\nCiao.\n\\end{document}')
  })

  it('does not insert where someone else changed the text', async function () {
    const { docs, reply } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'after:sec:2')] }, region('w1', 'New.')], { meanwhile: d => (d['main.tex'] = d['main.tex'].replace('a filter', 'two filters')) })
    expect(docs['main.tex']).to.equal(DOC.replace('a filter', 'two filters'))
    expect(reply).to.include('someone else changed this text')
  })

  it('writes a new part and loads it, once', async function () {
    const plan = { orders: [{ ...order('w1', 'new'), path: 'sections/new.tex' }], tasks: [['add-part', 'w1', 'main.tex', 'after:sec:2']] }
    const { docs } = await run({ 'main.tex': DOC }, [plan, region('w1', '\\section{New}')])
    expect(docs['main.tex']).to.equal(DOC.replace('\\section{End}', '\\input{sections/new}\n\n\\section{End}'))
    expect(docs['sections/new.tex']).to.equal('\\section{New}\n')
    restoreFetch()
    const loaded = { 'main.tex': DOC.replace('\\section{End}', '\\input{sections/new.tex}\n\\section{End}') }
    expect((await run(loaded, [plan, region('w1', 'Hi.')])).docs['main.tex']).to.equal(loaded['main.tex'])
    restoreFetch()
    const nowhere = await run({ 'main.tex': DOC }, [{ ...plan, tasks: [['add-part', 'w1', 'main.tex', 'after:sec:9']] }, 'ok'])
    expect(nowhere.prompts[1]).to.include('main.tex after:sec:9 is not a place')
  })

  it('loads a new part in the main document when the task names the new file itself', async function () {
    const plan = { orders: [{ ...order('w1', 'new'), path: 'sections/new.tex' }], tasks: [['add-part', 'w1', 'sections/new.tex', 'after:sec:2']] }
    const { docs } = await run({ 'main.tex': DOC }, [plan, region('w1', '\\section{New}')])
    expect(docs['main.tex']).to.equal(DOC.replace('\\section{End}', '\\input{sections/new}\n\n\\section{End}'))
  })

  it('has the writer load a part inside a region it rewrites', async function () {
    const { prompts, docs } = await run({ 'main.tex': DOC }, [
      { orders: [order('w2', 'body'), { ...order('w1', 'new'), path: 'new.tex' }], tasks: [['add-part', 'w1', 'main.tex', 'after:sec:1']] },
      region('w2', 'All.\n\\input{new}') + region('w1', 'Hi.'),
    ])
    expect(prompts[1]).to.include('Load the new file at after:sec:1 with \\input{new}.').and.include('must load the file new.tex')
    expect(docs['main.tex'].match(/\\input\{new\}/g)).to.have.lengthOf(1)
  })

  it('gives what no region explains to the writer that wrote the most lines', async function () {
    // two writers: each takes both regions of the first answer, and keeps its own
    const first = region('w1', '\\section{Intro}\nShort.') + region('w2', '\\section{End}\nA\nB\n\\bad')
    const { docs } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'sec:1'), order('w2', 'sec:3', { pages: 20 })] }, first, first, region('w2', '\\section{End}\nFixed.')],
      { compile: d => (d['main.tex'].includes('\\bad') ? { errors: [{ message: 'Undefined control sequence.' }] } : {}) }
    )
    expect(docs['main.tex']).to.include('Fixed.').and.not.include('\\bad')
  })

  it('tells the planner of the one image only where the agent has one (the benchmark)', function () {
    expect(planSystem(50, 'example-image')).to.include('every image the request asks for is the image file example-image')
    expect(planSystem(50)).to.not.include('example-image')
  })

  it('does not refresh what builds on an order that got a failure of the whole project', async function () {
    const solo = (id, anchor, deps = []) => order(id, anchor, { pages: 20, deps })
    const first = region('w1', '\\section{Intro}\nA\nB\nC') + region('w3', '\\section{End}\nSums it up.')
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [solo('w1', 'sec:1'), solo('w3', 'sec:3', [{ read: 'w1', why: 'it sums it up' }])], checks: [{ kind: 'source_contains', params: { text: 'never there' } }] }, first, first, first])
    expect(prompts.join('\n')).to.include('project: must contain the exact text "never there"').and.not.include('whose new text it builds on')
  })



  it('takes the plan as a strict schema: every field required, no free keys, the checks by kind', function () {
    const schema = planWire(8)
    const strict = node => {
      if (node?.type === 'object') {
        expect(node.additionalProperties).to.equal(false)
        expect(node.required).to.have.members(Object.keys(node.properties))
      }
      for (const v of Object.values(node ?? {})) if (v && typeof v === 'object') strict(v)
    }
    strict(schema)
    const order = schema.properties.orders.items.properties
    expect(order.features.items.properties.kind.enum).to.have.lengthOf(8)
    expect(order.checks.items.anyOf.map(c => c.properties.kind.enum[0])).to.include('env_count').and.not.include('pdf_font')
    // a flat check cannot be written: its params are an object of their own
    expect(order.checks.items.anyOf.find(c => c.properties.kind.enum[0] === 'env_count').properties.params.properties).to.have.keys('name', 'min', 'max', 'equals')
  })

  it('tells a writer that the PDF facts are of the compile its text was checked on', function () {
    const writer = new Writer(/** @type {any} */ ({ orders: [], after: [], plan: {}, draft: { ctx: makeCtx(), files: [], segments: [] }, team: [], writers: { tools: [] }, llm: {} }))
    expect(writer.tools({ pdf: {} }).pdf_facts.description).to.match(/^Return, for the compile your text was checked on, exact facts/)
  })

  it('does not load a part a writer loaded itself', async function () {
    // FC3CAD6C: the body writer loaded the new file, then code loaded it again after the body
    const { docs, prompts } = await run({ 'main.tex': DOC }, [
      { orders: [order('w2', 'sec:3'), { ...order('w1', 'new'), path: 'new.tex' }], tasks: [['add-part', 'w1', 'main.tex', 'after:body']] },
      region('w2', '\\section{End}\nBye.\n\\input{new}') + region('w1', 'Hi.'),
    ])
    expect(docs['main.tex'].match(/\\input\{new\}/g)).to.have.lengthOf(1)
    // a file still to be written is new, not empty
    expect(prompts[1]).to.include('- new.tex (new)')
  })

  it('adds an entry to the .bib file that is printed, and loads one that is there', async function () {
    const plan = { orders: [order('w1', 'par:1')], bibEntries: { k: '@book{k,}' } }
    const cite = region('w1', 'Intro \\cite{k}.')
    const two = await run({ 'main.tex': DOC.replace('Bye.', 'Bye.\\bibliography{refs}'), 'refs.bib': '@book{a,}', 'unused.bib': '@book{z,}' }, [plan, cite])
    expect(two.docs['refs.bib']).to.equal('@book{a,}\n\n@book{k,}\n')
    expect(two.docs['unused.bib']).to.equal('@book{z,}')
    restoreFetch()
    const unloaded = await run({ 'main.tex': DOC, 'mine.bib': '@book{z,}' }, [plan, cite])
    expect(unloaded.docs['main.tex']).to.include('\\bibliography{mine}')
    expect(unloaded.docs['mine.bib']).to.equal('@book{z,}\n\n@book{k,}\n')
    expect(unloaded.docs).to.not.have.property('references.bib')
    restoreFetch()
    const there = await run({ 'main.tex': DOC, 'mine.bib': '@book{k,}' }, [plan, cite])
    expect(there.docs['main.tex']).to.include('\\bibliography{mine}')
    expect(there.docs['mine.bib']).to.equal('@book{k,}')
    restoreFetch()
    // the last one loaded is empty, and the key is only in one that is not
    const empty = await run({ 'main.tex': DOC.replace('Bye.', 'Bye.\\bibliography{refs,extra}'), 'refs.bib': '@book{a,}', 'extra.bib': '', 'unused.bib': '@book{k,}' }, [plan, cite])
    expect(empty.docs['extra.bib']).to.equal('@book{k,}\n')
  })

  it('sends back an entry that would break an author-year bibliography', async function () {
    const natbib = DOC.replace('\n', '\n\\usepackage{natbib}\n')
    const entry = k => ({ orders: [order('w1', 'par:1')], bibEntries: { k } })
    const { docs, prompts } = await run({ 'main.tex': natbib }, [entry('\\bibitem{k} Knuth.'), entry('\\bibitem[Knuth(1984)]{k} Knuth.'), region('w1', 'Intro \\citep{k}.')])
    expect(prompts[1]).to.include('these entries need a label').and.include(': k.')
    expect(docs['main.tex']).to.include('\\bibitem[Knuth(1984)]{k} Knuth.')
  })

  it('sets up a bibliography of the kind of the entries when there is none', async function () {
    const cite = region('w1', 'Intro \\cite{k}.')
    const item = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: 'Knuth.', l: 'Lamport.' } }, cite])
    expect(item.docs['main.tex']).to.include('Bye.\n\n\\begin{thebibliography}{99}\n\\bibitem{k} Knuth.\n\\bibitem{l} Lamport.\n\\end{thebibliography}\n\n\\end{document}')
    restoreFetch()
    const bib = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: '@book{k,}' } }, cite])
    expect(bib.docs['main.tex']).to.include('\\bibliographystyle{plain}\n\\bibliography{references}\n\n\\end{document}')
    expect(bib.docs['references.bib']).to.equal('@book{k,}\n')
    restoreFetch()
    const biblatex = await run({ 'main.tex': DOC.replace('\n', '\n\\usepackage{biblatex}\n') }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: '@book{k,}' } }, cite])
    expect(biblatex.docs['main.tex']).to.include('\\addbibresource{references.bib}\n\\begin{document}').and.include('\\printbibliography').and.not.include('\\bibliography{')
  })

  it('calls no writer when code does it all', async function () {
    const { docs, steps } = await run({ 'main.tex': DOC }, [{ tasks: [['use-package', 'booktabs']] }])
    expect(docs['main.tex']).to.include('\\usepackage{booktabs}')
    expect(steps).to.deep.equal(['planner.plan', 'planner.plan', 'hddl', 'check', 'summary', 'planner.plan'])
  })

  it('fixes errors: a missing package by code, the rest by a writer, and reads nothing for it', async function () {
    const broken = DOC.replace('Intro text.', '\\toprule').replace('Bye.', '\\foo')
    const errors = d => [
      ...(d.includes('{booktabs}') ? [] : [{ message: 'Undefined control sequence.', file: './main.tex', line: '4' }]),
      ...(d.includes('\\foo') ? [{ message: 'Undefined control sequence.', file: './main.tex', line: '10' }] : []),
    ]
    const compile = d => ({ errors: errors(d['main.tex']) })
    const { docs, prompts, steps, reply } = await run({ 'main.tex': broken }, [{ tasks: [['fix-errors']] }, region('main.tex sec:3', '\\section{End}\nBye.')], { compile, readAll: false })
    expect(docs['main.tex']).to.equal(broken.replace('{article}\n', '{article}\n\\usepackage{booktabs}\n').replace('\\foo', 'Bye.'))
    expect(prompts[1]).to.include('at the line: \\foo').and.not.include('at the line: \\toprule')
    expect(steps).to.deep.equal(['planner.plan', 'hddl', 'planner.write', 'check', 'summary', 'planner.plan'])
    expect(reply).to.include('every fact was tested')
    restoreFetch()
    const clean = await run({ 'main.tex': DOC }, [{ tasks: [['fix-errors']] }, 'It compiles.'])
    expect(clean.prompts[1]).to.include('compiles without errors')
  })

  it('waits when web refuses to compile again so soon', async function () {
    let compiles = 0
    const { steps } = await run({ 'main.tex': DOC }, [{ tasks: [['use-package', 'booktabs']] }], { compile: () => (compiles++ ? {} : { success: false, status: 'too-recently-compiled', pageCount: null }) })
    expect(steps.filter(s => s === 'check')).to.have.lengthOf(1)
    expect(compiles).to.equal(2)
  })

  it('writes a region whose errors are not all missing packages', async function () {
    const broken = DOC.replace('Intro text.', '\\toprule\n\\foo')
    const errors = lines => lines.map(line => ({ message: 'Undefined control sequence.', file: 'main.tex', line }))
    const compile = d => ({ errors: d['main.tex'].includes('\\foo') ? errors([undefined, 4, 5]) : d['main.tex'].includes('{booktabs}') ? [] : errors([4]) })
    const { docs, steps } = await run({ 'main.tex': broken }, [{ tasks: [['fix-errors']] }, region('main.tex sec:1', '\\section{Intro}\n\\toprule')], { compile })
    expect(docs['main.tex']).to.include('\\usepackage{booktabs}').and.not.include('\\foo')
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
  })

  it('fits what the log measures: an image, a table and a drawing by code', async function () {
    const image = '\\begin{figure}\n\\includegraphics[scale=3,angle=90]{a}\n\\end{figure}'
    const tabular = '\\begin{tabular}{l}\nlong\n\\end{tabular}'
    const wide = DOC.replace('Intro text.', image).replace('Bye.', `\\begin{table}\n${tabular}\n\\end{table}`)
    const box = (pt, from, to = from) => ({ message: `Overfull \\hbox (${pt}pt too wide) in paragraph at lines ${from}--${to}`, file: './main.tex' })
    const log = d => [...(d.includes('scale=3') ? [box(80, 5)] : []), ...(d.includes('{adjustbox}') ? [] : [box(50.2, 13, 16)])]
    const compile = d => ({ typesetting: log(d['main.tex']) })
    const one = await run({ 'main.tex': wide }, [{ tasks: [['fit', 'main.tex', 'sec:1']] }], { compile })
    expect(one.docs['main.tex']).to.equal(wide.replace('scale=3,angle=90', 'width=\\linewidth,angle=90'))
    restoreFetch()
    const all = await run({ 'main.tex': wide }, [{ tasks: [['fit', 'main.tex', 'body']] }], { compile })
    expect(all.docs['main.tex']).to.include(`\\begin{adjustbox}{max width=\\linewidth}\n${tabular}\n\\end{adjustbox}`).and.include('width=\\linewidth,').and.include('\\usepackage{adjustbox}')
    expect(all.steps).to.include('check').and.not.include('planner.write')
    restoreFetch()
    const none = await run({ 'main.tex': wide }, [{ tasks: [['fit', 'main.tex', 'sec:2']] }, 'ok'], { compile })
    expect(none.prompts[1]).to.include('reports nothing there')
  })

  it('loosens the lines of a paragraph that is too wide, and takes the setting back when it does not help', async function () {
    const loose = '\\setlength{\\emergencystretch}{3em}'
    const wide = d => ({ typesetting: [{ message: 'Overfull \\hbox (20pt too wide) in paragraph at lines 7--8', file: './main.tex', content: '[]\\OT1/cmr/m/n/10 We use a fil-ter.' }], at: d })
    const plan = { orders: [order('w1', 'par:2')] }
    const write = (compile, project = DOC) => run({ 'main.tex': project }, [plan, region('w1', 'We use a filter now.'), region('w1', 'Short.')], { compile: d => compile(d['main.tex']), replyByCode: true })
    const writes = r => r.steps.filter(s => s === 'planner.write').length
    const helps = await write(t => (t.includes(loose) ? {} : wide(t)))
    expect(helps.docs['main.tex']).to.include(`${loose}\n\\begin{document}`).and.include('We use a filter now.')
    expect(writes(helps)).to.equal(1)
    restoreFetch()
    const not = await write(t => (t.includes('Short.') ? {} : wide(t)))
    expect(not.docs['main.tex']).to.include('Short.').and.not.include('emergencystretch')
    expect(writes(not)).to.equal(2)
    restoreFetch()
    // in a part, whose lines do not move, the same message comes back: the writer still gets its turn
    const parts = { 'main.tex': DOC.replace('Intro text.', '\\input{part}'), 'part.tex': 'Old text of the part.' }
    const inPart = { typesetting: [{ message: 'Overfull \\hbox (20pt too wide) in paragraph at lines 1--1', file: './part.tex', content: '[]\\OT1/cmr/m/n/10 Wide text of the part.' }] }
    const part = await run(parts, [{ orders: [{ ...order('w1', 'par:1'), path: 'part.tex' }] }, region('w1', 'Wide text of the part.'), region('w1', 'Short.')], { compile: d => (d['part.tex'].includes('Short.') ? {} : inPart), replyByCode: true })
    expect(part.docs).to.deep.equal({ ...parts, 'part.tex': 'Short.' })
    restoreFetch()
    // two actions of code: what one gains is no reason to keep the other
    const image = '\\includegraphics[scale=3]{a}'
    const both = DOC.replace('Intro text.', image).replace('We use', 'A\\\\We use')
    const fits = await run({ 'main.tex': both }, [{ tasks: [['fit', 'main.tex', 'sec:1'], ['fit', 'main.tex', 'sec:2']] }, region('main.tex sec:2', '\\section{Methods}\nShort.')], {
      compile: d => ({ typesetting: [...(d['main.tex'].includes('scale=3') ? [{ message: 'Overfull \\hbox (80pt too wide) in paragraph at lines 4--4', file: './main.tex' }] : []), ...(d['main.tex'].includes('Short.') ? [] : wide(d).typesetting)] }),
      replyByCode: true,
    })
    expect(fits.docs['main.tex']).to.include('width=\\linewidth').and.include('Short.').and.not.include('emergencystretch')
    restoreFetch()
    // a writer that fails does not take the turn of what costs no call
    const never = order('w2', 'par:3', { checks: [{ kind: 'source_contains', params: { text: 'good' } }] })
    const sorry = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2'), never] }, `${region('w1', 'We use a filter now.')}\n${region('w2', 'Bad.')}`, 'sorry'], {
      compile: d => (d['main.tex'].includes(loose) ? {} : wide(d)),
      replyByCode: true,
    })
    expect(sorry.docs['main.tex']).to.include(loose)
    restoreFetch()
    // the first draft of an order that had to wait is not one of its fixes
    const words = ['good', 'fine']
    const asks = order('w2', 'par:3', { checks: words.map(text => ({ kind: 'source_contains', params: { text } })) })
    const drafts = ['a', 'good', 'good, fine'].map(t => region('w2', `Now ${t}.`))
    const late = await run({ 'main.tex': DOC }, [{ tasks: [['fit', 'main.tex', 'sec:2']], orders: [asks] }, ...drafts], { compile: d => (d['main.tex'].includes(loose) ? {} : wide(d)), replyByCode: true })
    expect(late.docs['main.tex']).to.include(loose).and.include('Now good, fine.')
    restoreFetch()
    // set in another file of the project
    const set1 = { 'main.tex': DOC.replace('{article}', '{article}\\input{setup}'), 'setup.tex': '\\setlength{\\emergencystretch}{1em}' }
    const other = await run(set1, [plan, region('w1', 'We use a filter now.'), region('w1', 'Short.')], { compile: d => (d['main.tex'].includes('Short.') ? {} : wide(d)), replyByCode: true })
    expect(other.docs['main.tex']).to.equal(set1['main.tex'].replace('We use a filter.', 'Short.'))
    restoreFetch()
    const own = DOC.replace('{article}', '{article}\\sloppy')
    const set = await write(t => (t.includes('Short.') ? {} : wide(t)), own)
    expect(set.docs['main.tex']).to.equal(own.replace('We use a filter.', 'Short.'))
  })

  it('lets the words of many cells break, a few at a time, without a writer', async function () {
    const names = ['Calibration', 'Centrifugation', 'Acceptance', 'Homogenisation', 'Determination']
    const table = ['\\begin{tabular}{p{1cm}}', ...names.map(n => `${n} \\\\`), '\\end{tabular}'].join('\n')
    const compile = (d, stuck = '') => ({
      typesetting: d['main.tex'].split('\n').flatMap((l, i) => {
        const word = names.find(n => l.startsWith(n) || (n === stuck && l.includes(n)))
        return word ? [{ message: `Overfull \\hbox (9pt too wide) in paragraph at lines ${i + 1}--${i + 1}`, file: './main.tex', content: `[]|\\OT1/cmr/m/n/10 ${word}` }] : []
      }),
    })
    const plan = { orders: [order('w1', 'par:2')] }
    const { docs, steps } = await run({ 'main.tex': DOC }, [plan, region('w1', table)], { compile: d => compile(d), replyByCode: true })
    expect(docs['main.tex']).to.equal(DOC.replace('We use a filter.', names.reduce((t, n) => t.replace(n, `\\hspace{0pt}${n}`), table)))
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    restoreFetch()
    // one that cannot break anywhere: taken back, and for the writer
    const one = table.split('\n').filter((_, i) => i < 2 || i > names.length).join('\n')
    const stuck = await run({ 'main.tex': DOC }, [plan, region('w1', one), region('w1', 'Short.')], { compile: d => compile(d, 'Calibration'), replyByCode: true })
    expect(stuck.docs['main.tex']).to.equal(DOC.replace('We use a filter.', 'Short.'))
    expect(stuck.prompts.at(-1)).to.include('could not break "Calibration"').and.not.include('hspace{0pt}')
  })

  it('lets a writer search the text it is shown, and says what is still being written', async function () {
    // the fix was undone: the project still has its text, the draft does not
    const search = { calls: [['grep', { pattern: 'alpha|beta' }], ['get_outline', { path: 'main.tex' }]] }
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, region('w1', 'alpha'), region('w1', '\\section{beta}'), search, region('w1', 'gamma')], {
      compile: d => ({ success: false, errors: [...Array(d['main.tex'].includes('beta') ? 2 : d['main.tex'].includes('alpha') ? 1 : 0)].map((_, i) => ({ message: `Error ${i}.`, file: 'main.tex', line: 7 })), ...(d['main.tex'].includes('gamma') ? { success: true } : {}) }),
    })
    const found = prompts[4].slice(prompts[3].length)
    expect(found).to.match(/main\.tex:\d+:alpha/).and.not.include('beta')

    // two writers at once: one searches while the other has not submitted
    const draft = new Draft(/** @type {any} */ ({ context: { files: [] } }), [{ path: 'main.tex', docId: 'd', content: 'old\nOld.' }])
    draft.addFile('b.tex', 'w2')
    const turns = new Turns()
    const team = []
    for (const [id, path] of [['w1', 'main.tex'], ['w2', 'b.tex']]) team.push(new Writer(/** @type {any} */ ({ orders: [{ id, path }], after: [], plan: {}, draft, turns, team, writers: { tools: ['grep'] }, llm: {} })))
    const grep = async pattern => await team[0].tools().grep.execute({ pattern, pathGlob: '*.tex' }, {})
    team.forEach(w => turns.begin(w))
    expect(await grep('appendix')).to.equal('No matches found\n(Still being written, so this may be the old text: w2, b.tex lines 1-1)')
    // the other one submits after the text was searched, before the answer is back
    draft.ctx.onToolEvent = async ({ status }) => {
      if (status !== 'completed') return
      draft.segments.find(s => s.id === 'w2').text = '\\appendix'
      turns.end(team[1])
    }
    expect(await grep('appendix')).to.include('No matches found\n(Still being written')
    expect(await grep('appendix')).to.equal('b.tex:1:\\appendix')
  })

  it('goes back to the table as it was when its first change breaks the project', async function () {
    const table = '\\begin{table}\n\\caption{C}\n\\begin{tabular}{l}\na \\\\\nb \\\\\n\\end{tabular}\n\\end{table}'
    const main = DOC.replace('We use a filter.', table)
    const compile = d => {
      const text = d['main.tex']
      if (text.includes('longtable')) return { success: false, pageCount: null, errors: [{ message: 'longtable not in 1-column mode.' }] }
      return text.includes('max totalheight') ? {} : { warnings: [{ message: `Float too large for page by 99.0pt on input line ${text.split('\n').indexOf('\\end{table}') + 1}.`, file: './main.tex' }] }
    }
    const { docs, steps } = await run({ 'main.tex': main }, [{ tasks: [['fit', 'main.tex', 'body']] }], { compile })
    expect(docs['main.tex']).to.include('max totalheight').and.include('\\end{adjustbox}\n\\end{table}').and.not.include('longtable')
    expect(steps).to.not.include('planner.write')
  })

  // the run of 2026-12-07: two writers' fixes left a table of 19pt too wide at 15pt
  it('scales what a writer made a little too wide, without asking it again', async function () {
    const drawing = '\\begin{tikzpicture}\n\\node{a};\n\\end{tikzpicture}'
    const compile = d => ({ typesetting: d['main.tex'].includes('{tikzpicture}') && !d['main.tex'].includes('{adjustbox}') ? [{ message: 'Overfull \\hbox (81.0pt too wide) in paragraph at lines 10--11', file: './main.tex' }] : [] })
    const { docs, steps, reply } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, region('w1', drawing)], { compile })
    expect(docs['main.tex']).to.include(`{max width=\\linewidth}\n${drawing}\n\\end{adjustbox}`)
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    expect(reply).to.include('every fact was tested')
  })

  it('tells the writer, and then the planner, why a table does not fit and what helps', async function () {
    const table = '\\begin{tabular}{p{1cm}l}\nFingerprinting & a \\\\\n\\end{tabular}'
    const compile = d => ({ typesetting: d['main.tex'].includes('Fingerprinting') ? [{ message: `Overfull \\hbox (15.0pt too wide) in paragraph at lines ${d['main.tex'].split('\n').findIndex(l => l.startsWith('Finger')) + 1}--8`, file: './main.tex' }] : [] })
    const { prompts, results, docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2')] }, region('w1', table)], { compile })
    for (const told of [prompts[2], results[0]]) expect(told).to.include('wider than its column').and.include('The columns are: \\begin{tabular}{p{1cm}l}')
    expect(docs['main.tex']).to.not.include('adjustbox')
  })

  it('gives a box too wide outside every region to the planner, not to a writer that cannot reach it', async function () {
    // code inserts the entry, with a long URL; no writer may rewrite it
    const compile = d => {
      const line = d['main.tex'].split('\n').findIndex(l => l.startsWith('\\bibitem')) + 1
      return { typesetting: line ? [{ message: `Overfull \\hbox (40.0pt too wide) in paragraph at lines ${line}--${line}`, file: './main.tex' }] : [] }
    }
    const { steps, results } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: 'https://example.org/a/very/long/url' } }, region('w1', 'Intro \\cite{k}.')], { compile })
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    expect(results[0]).to.include('40pt too wide')
  })

  it('judges a slide that is too high, and ignores checks the planner was not told about', async function () {
    const slides = DOC.replace('Intro text.', '\\begin{frame}\nold\n\\end{frame}')
    const { reply } = await run({ 'main.tex': slides }, [{ orders: [order('w1', 'env:frame:1')], checks: [{ kind: 'pdf_no_issue', params: { issue: 'overflow' } }] }, region('w1', '\\begin{frame}\nnew\n\\end{frame}')], {
      compile: () => ({ typesetting: [{ message: 'Overfull \\vbox (45.0pt too high) detected at line 6', file: 'main.tex' }] }),
    })
    expect(reply).to.include('45pt too high').and.not.include('no overflow')
  })

  it('writes what needs nothing at the same time, and the rest after what it needs', async function () {
    const solo = (id, anchor, deps = []) => order(id, anchor, { pages: 20, deps })
    const { docs, prompts, steps } = await run({ 'main.tex': DOC }, [
      { orders: [solo('w3', 'sec:3', [{ read: 'w1', why: 'it sums it up' }]), solo('w1', 'sec:1'), solo('w2', 'sec:2')] },
      region('w1', '\\section{Intro}\nFirst.') + region('w2', 'not its region'),
      region('w2', '\\section{Methods}\nSecond.'),
      region('w3', '\\section{End}\nThird.'),
    ])
    expect(docs['main.tex']).to.equal(DOC.replace('Intro text.', 'First.').replace('We use a filter.', 'Second.').replace('Bye.', 'Third.'))
    expect(steps).to.deep.equal(['planner.plan', 'planner.plan', 'hddl', 'planner.write', 'planner.write', 'planner.write', 'check', 'summary', 'planner.plan'])
    // w2 started before w1 was there, w3 after it
    expect(prompts[2]).to.include('Intro text.').and.include('%% (w1 rewrites the following text)').and.include('- w1 (main.tex sec:1): write w1')
    expect(prompts[3]).to.include('<needed for="w3" from="w1" why="it sums it up">\n\\section{Intro}\nFirst.')
  })

  it('wants every item of the request covered, and gives the writer its items', async function () {
    const orders = [order('w1', 'par:1')]
    const { prompts } = await run({ 'main.tex': DOC }, [
      { orders, items: [] },
      { orders, items: [{ item: 'a', by: ['w1'] }, { item: 'footnotes in both tables', by: ['w7'] }] },
      { orders, items: [{ item: 'footnotes in both tables', by: ['w1'] }, { item: 'tikz', by: ['use-package'] }], tasks: [['use-package', 'tikz']] },
      region('w1', 'Hi.'),
    ])
    expect(prompts[1]).to.include('"items" is empty')
    expect(prompts[2]).to.include('nothing covers these items: "footnotes in both tables"')
    expect(prompts[3]).to.match(/in full.*\n- footnotes in both tables\n/).and.not.include('- tikz')
  })

  it('lets whoever writes the whole text write the preamble, and nobody else', async function () {
    const pre = region('preamble:main.tex', '\\documentclass{article}\n\\newcommand{\\x}{X}')
    const body = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'body')] }, region('w1', '\\x') + pre])
    expect(body.docs['main.tex']).to.include('\\newcommand{\\x}')
    restoreFetch()
    const part = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:1')] }, region('w1', '\\section{Intro}') + pre])
    expect(part.docs['main.tex']).to.not.include('\\newcommand')
    expect(part.prompts[1]).to.not.include('BEGIN preamble')
  })

  it('writes the preamble with the body, or before the rest', async function () {
    const both = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'body'), order('w2', 'preamble')] }, region('w1', 'Hi.') + region('w2', '\\documentclass{article}\n\\setlength{\\parindent}{0pt}')])
    expect(both.steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    restoreFetch()
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:1', { pages: 20 }), order('w2', 'preamble')] }, region('w2', '\\documentclass{article}\n\\newcommand{\\x}{X}'), region('w1', '\\x')])
    expect(prompts[2]).to.include('BEGIN w1').and.include('\\newcommand{\\x}{X}')
  })

  it('reads a region with curly quotes or closed with the marker, not one that was cut off', async function () {
    for (const [reply, taken] of [['<region id=“w1”>\nNew.\n</region>', true], ['<region id="w1">\nNew.\n\n%%<<< END w1', true], ['<region id="w1">\nNew.', false]]) {
      const { docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')] }, String(reply)])
      expect(docs['main.tex'].includes('New.')).to.equal(taken)
      restoreFetch()
    }
  })

  it('reads a region opened with the marker of the prompt, as writers copy it', async function () {
    // EB5256AD: w1 closed with its marker, then w2 opened with its own, after a line of the document
    const reply = '<region id="w1">\nOne.\n%%<<< END w1\n\\begin{document}%%>>> BEGIN w2\nTwo.\n%%<<< END w2\n</region>'
    const { docs, prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1'), order('w2', 'par:2')] }, reply])
    expect(prompts).to.have.lengthOf(2)
    expect(docs['main.tex']).to.include('One.').and.include('Two.')
    expect(docs['main.tex'].match(/\\begin\{document\}/g)).to.have.lengthOf(1)
  })

  it('reads a region whose tag wraps the marker of the prompt, without the tag in the text', async function () {
    const { docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1')] }, '<region id="w1">\n%%>>> BEGIN w1\nOne.\n%%<<< END w1\n</region>'])
    expect(docs['main.tex']).to.include('One.').and.not.include('<region').and.not.include('%%')
  })

  it('reports a paragraph that was written twice', async function () {
    const long = 'A long paragraph that the document has once. '.repeat(6).trim()
    const doc = DOC.replace('Intro text.', long)
    const { prompts, docs } = await run({ 'main.tex': doc }, [{ orders: [order('w1', 'par:2')] }, region('w1', long), region('w1', 'We use a filter, too.')])
    expect(prompts[2]).to.include('must not be in the document twice')
    expect(docs['main.tex'].split(long)).to.have.lengthOf(2)
    restoreFetch()
    const same = await run({ 'main.tex': doc.replace('Bye.', long) }, [{ orders: [order('w1', 'par:1')] }, region('w1', long)])
    expect(same.reply).to.not.include('twice')
  })

  it('answers with what the planner says once it knows the result', async function () {
    const plan = { orders: [order('w1', 'par:1')] }
    const compile = () => ({ errors: [{ message: 'Bad.' }] })
    const { reply, results } = await run({ 'main.tex': DOC }, [plan, region('w1', 'Hola.')], { compile, after: ['He cambiado la introducción.'] })
    expect(reply).to.equal('He cambiado la introducción.')
    expect(results[0]).to.include('Bad.').and.include('Project map, as it is now')
  })

  it('with replyByCode, writes the reply itself when nothing is open, and asks the planner only for what is', async function () {
    const plan = { orders: [order('w1', 'par:1')] }
    const done = await run({ 'main.tex': DOC }, [plan, region('w1', 'Hola.')], { replyByCode: true })
    expect(done.steps).to.deep.equal(['planner.plan', 'planner.plan', 'hddl', 'planner.write', 'check', 'summary'])
    expect(done.reply).to.include('Changed:').and.include('write w1')
    const compile = () => ({ errors: [{ message: 'Bad.' }] })
    const open = await run({ 'main.tex': DOC }, [plan, region('w1', 'Hola.')], { compile, after: ['He cambiado la introducción.'], replyByCode: true })
    expect(open.reply).to.equal('He cambiado la introducción.')
  })

  it('plans again for what the first plan did not achieve, at most three times', async function () {
    const plan = { calls: [['read_file', { path: 'main.tex' }], ['submit_plan', { items: [{ item: 'x', by: ['w1'] }], orders: [order('w1', 'par:1')] }]] }
    let n = 0
    const texts = () => region('w1', `Text ${n++}.`)
    const replies = [{ orders: [order('w1', 'par:1', { checks: [{ kind: 'source_contains', params: { text: 'never' } }] })] }, texts(), texts(), texts(), texts(), texts()]
    const compile = () => ({ success: false, errors: [{ message: `Bad ${n}.` }] })
    const { results, steps, reply } = await run({ 'main.tex': DOC }, replies, { compile, after: [plan, plan, plan, 'It does not work.'] })
    expect(steps.filter(s => s === 'summary')).to.have.lengthOf(3)
    expect(results[2]).to.include('Answer the user now, from your plan and this result').and.not.include('Project map')
    expect(reply).to.equal('It does not work.')
  })

  it('sends text that had to stay back to its writer, in the same conversation', async function () {
    const keep = { orders: [order('w1', 'par:1', { keep: ['par:1'], pages: 20 }), order('w2', 'par:2', { keep: ['par:2'], pages: 20 })] }
    const { docs, prompts } = await run({ 'main.tex': DOC }, [keep, region('w1', 'We use a filter. More.'), region('w2', 'We use a filter. More.'), region('w1', 'Intro text. More.')])
    expect(prompts).to.have.lengthOf(4)
    expect(prompts[3]).to.include('Keep this text in the region, word for word:\n- Intro text.').and.include('w1: this text must be in the region as it was, word for word: "Intro text."')
    expect(docs['main.tex']).to.equal(DOC.replace('Intro text.', 'Intro text. More.').replace('a filter.', 'a filter. More.'))
  })

  it('deletes a region without a writer, and checks text that has to go', async function () {
    const gone = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:2', { intent: '', delete: ['par:2'] })] }])
    expect(gone.docs['main.tex']).to.equal(DOC.replace('We use a filter.', ''))
    expect(gone.steps).to.not.include('planner.write')
    restoreFetch()
    const part = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:2', { delete: ['par:2'] })] }, region('w1', '\\section{Methods}\nNew.\n\nWe use a filter.'), region('w1', '\\section{Methods}\nNew.')])
    expect(part.prompts[2]).to.include('this text must go, and is still in the project: "We use a filter."')
    expect(part.docs['main.tex']).to.not.include('a filter')
    restoreFetch()
    const outside = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:2', { delete: ['par:1'] })] }, 'ok'])
    expect(outside.prompts[1]).to.include('w1 keeps or deletes par:1, which is not in its region sec:2')
    restoreFetch()
    const keeps = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:2', { keep: ['par:9'] })] }, 'ok'])
    expect(keeps.prompts[1]).to.include('w1 keeps or deletes par:9')
  })

  it('keeps a good document when the LLM fails during a fix', async function () {
    const fail = { get calls() { throw new Error('no balance') } }
    const { reply, docs } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'par:1', { checks: [{ kind: 'source_contains', params: { text: 'better' } }] })] }, region('w1', 'Good.'), fail])
    expect(docs['main.tex']).to.include('Good.')
    expect(reply).to.include('must contain the exact text "better"')
  })

  it('does again what the writers undid, by code, before it compiles', async function () {
    const { docs, steps } = await run({ 'main.tex': DOC }, [
      { orders: [order('w1', 'preamble')], tasks: [['use-package', 'lipsum']] },
      region('w1', '\\documentclass[a4paper]{article}\n'),
    ])
    expect(docs['main.tex']).to.include('[a4paper]').and.include('\\usepackage{lipsum}')
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    expect(steps.filter(s => s === 'check')).to.have.lengthOf(1)
  })

  it('lets a writer look things up, and read what another one is writing once it is there', async function () {
    const solo = (id, anchor) => order(id, anchor, { pages: 20 })
    const { prompts, docs } = await run({ 'main.tex': DOC }, [
      { orders: [solo('w1', 'par:1'), solo('w2', 'par:2')] },
      { calls: [['read_file', { path: 'main.tex', fromLine: 6, toLine: 8 }]] },
      region('w2', 'Second.\n\nOne.\n\nMore.'),
      region('w1', 'First, like the second.'),
    ])
    // all of it, also when it has become longer
    expect(prompts[3]).to.include('7: Second.').and.include('11: More.')
    expect(docs['main.tex']).to.include('First, like the second.').and.include('Second.')
  })

  it('keeps everything the user said, and only the last replies', function () {
    const chatHistory = Array.from({ length: 10 }, (_, i) => [{ role: 'user', content: `ask ${i}` }, { role: 'assistant', content: `reply ${i}` }]).flat()
    const text = describeRequest(/** @type {any} */ ({ userMessage: 'now', chatHistory }), /** @type {any} */ ({}))
    expect(text).to.include('User: ask 0\n').and.include('Assistant: reply 9').and.not.include('reply 5')
  })

  it('writes a new document with one writer, and plans its parts when one answer cannot hold it', async function () {
    const EMPTY = '\\documentclass{article}\n\\begin{document}\n\\end{document}'
    const whole = region('w1', '\\documentclass{article}\n\\begin{document}\nAll of it.\n\\end{document}')
    const one = await run({ 'main.tex': EMPTY }, [whole, 'Your document is written.'], { readAll: false, soloWhenEmpty: true })
    expect(one.docs['main.tex']).to.include('All of it.')
    // the planner only answers the user
    expect(one.prompts).to.have.lengthOf(2)
    expect(one.prompts[1]).to.include('One writer wrote the document for it, without a plan')
    expect(one.reply).to.equal('Your document is written.')
    restoreFetch()
    const cut = '<region id="w1">\n\\documentclass{article}\n\\begin{document}\nChapter 1 of 70'
    const parts = await run({ 'main.tex': EMPTY }, [cut, cut, { orders: [order('w1', 'body', { pages: 4 })] }, region('w1', 'A part.')], { readAll: false, soloWhenEmpty: true })
    expect(parts.prompts[2]).to.include('Project map:')
    expect(parts.docs['main.tex']).to.include('A part.').and.not.include('Chapter 1')
  })

  it('writes short new files with one writer, and long ones each with its own', async function () {
    const files = pages => ['a.tex', 'b.tex'].map((path, i) => ({ ...order(`w${i + 1}`, 'new', { pages }), path }))
    const tasks = [['add-part', 'w1', 'main.tex', 'after:sec:1'], ['add-part', 'w2', 'main.tex', 'after:sec:1']]
    const short = await run({ 'main.tex': DOC }, [{ orders: files(2), tasks }, region('w1', 'A.') + region('w2', 'B.')])
    expect(short.steps.filter(s => s === 'planner.write')).to.have.lengthOf(1)
    restoreFetch()
    const { steps, docs } = await run({ 'main.tex': DOC }, [{ orders: files(8), tasks }, region('w1', 'A.'), region('w2', 'B.')])
    expect(steps.filter(s => s === 'planner.write')).to.have.lengthOf(2)
    expect(docs['main.tex']).to.include('\\input{a}\n\n\\input{b}\n\n\\section{Methods}')
  })

  it('rejects orders that need each other, and deps that do not exist', async function () {
    const dep = read => [{ read, why: '' }]
    const { prompts } = await run({ 'main.tex': DOC }, [{ orders: [order('w1', 'sec:1', { deps: dep('w2') }), order('w2', 'sec:2', { deps: dep('main.tex sec:1') })] }, { orders: [order('w1', 'sec:1', { deps: dep('main.tex sec:9') })] }, 'ok'])
    expect(prompts[1]).to.include('these orders need each other: w1 needs w2 needs w1')
    expect(prompts[2]).to.include('w1 needs "main.tex sec:9", which is neither an order nor a region')
  })

  it('shows a writer what is near its region, needed or referred to, not the whole project', async function () {
    const far = 'far away. '.repeat(2000)
    const doc = DOC.replace('Intro text.', `See \\ref{tab:a}.\n\n${far}`).replace('Bye.', '\\label{sec:end} Bye.')
    const { prompts } = await run({ 'main.tex': doc, 'data.tex': 'DATA\n\n\\begin{table}\nTHE TABLE \\label{tab:a}\n\\end{table}' }, [{ orders: [order('w1', 'par:1', { deps: [{ read: 'data.tex par:1', why: 'numbers' }] })] }, region('w1', 'Hi.')])
    expect(prompts[1].length).to.be.below(9000)
    expect(prompts[1]).to.include('characters not shown').and.include('>\nDATA\n<').and.include('THE TABLE').and.include('Labels in the project: sec:end, tab:a')
  })

  it('repairs only the region that fails', async function () {
    const { prompts, docs } = await run(
      { 'main.tex': DOC },
      [{ orders: [order('w1', 'sec:1'), order('w2', 'sec:3')] }, region('w1', '\\section{Intro}\nFine.') + region('w2', '\\section{End}\n\\bad'), region('w2', '\\section{End}\nGood.')],
      { compile: d => ({ errors: d['main.tex'].includes('\\bad') ? [{ message: 'Undefined control sequence.', file: 'main.tex', line: d['main.tex'].split('\n').indexOf('\\bad') + 1 }] : [] }) }
    )
    // w2 is as its writer gave it, which the conversation has; the preamble it may now fix is new to it
    expect(prompts[2].split('This is not right yet')[1]).to.include('BEGIN preamble:main.tex').and.not.include('BEGIN w')
    expect(docs['main.tex']).to.include('Fine.').and.include('Good.')
  })

  it('does not set up a second bibliography', async function () {
    const { prompts } = await run({ 'main.tex': DOC.replace('Bye.', '\\begin{thebibliography}{9}\n\\end{thebibliography}') }, [{ orders: [order('w1', 'par:1')], bibEntries: { k: '@book{k,}' } }, 'ok'])
    expect(prompts[1]).to.include('(add-entry k bibtex) cannot be done').and.include('(bib-takes bibtex)')
  })

  it('reads a plan closed with one brace too many', async function () {
    const { extractJson } = await import('../../../app/js/llmJson.js')
    expect(extractJson('{"orders": [{"id": "w1"}], "tasks": []}}')).to.deep.equal({ orders: [{ id: 'w1' }], tasks: [] })
    expect(extractJson('{"orders": [{"id": "w1"}]}, "tasks": []}')).to.equal(null)
  })

  it('reads a follow-up with the conversation and the selection', function () {
    const text = describeRequest(/** @type {any} */ ({ userMessage: 'yes', chatHistory: [{ role: 'assistant', content: 'Shall I?' }], selection: { docId: 'doc111', fromLine: 1, toLine: 3 } }), /** @type {any} */ (makeCtx()))
    expect(text).to.equal('Earlier in this conversation (these requests are already done, but what the user said about how to work, or never to do, still holds):\nAssistant: Shall I?\n\nCurrent request (do this):\nyes\n(The user selected main.tex lines 2-4.)')
    expect(describeRequest(/** @type {any} */ ({ userMessage: 'hi' }), /** @type {any} */ (makeCtx()))).to.equal('hi')
  })
})
