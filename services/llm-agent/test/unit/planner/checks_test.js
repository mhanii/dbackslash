// @ts-check
import { expect } from 'chai'
import { CHECKS, judge } from '../../../app/js/planner/checks.js'
import { Draft } from '../../../app/js/planner/draft.js'
import { makeCtx } from '../tools/helpers.js'

const page = (number, ...texts) => ({ number, height: 100, spans: texts.map(([text, top = 50]) => ({ text, top })) })
const PDF = { pages: [page(1, ['My Title', 10]), page(2, ['Even header', 5])], fonts: { f1: { family: 'ABCDEF+Crlt' } }, fontNames: [] }
const passes = (kind, params, text = '') => CHECKS[kind].run(params, /** @type {any} */ ({ text, root: '\\documentclass{article}\\usepackage{tikz}', files: {}, compiled: { pageCount: 2 }, pdf: PDF }))[0]

/** @param {string} doc @param {string} written */
function draftOf(doc, written) {
  const draft = new Draft(/** @type {any} */ (makeCtx()), [{ path: 'main.tex', docId: 'd', content: doc.replace('@', 'old') }])
  const at = doc.indexOf('@')
  draft.cut(draft.files[0], [{ id: 'w1', from: at, to: at + 3 }])
  Object.assign(/** @type {any} */ (draft.segments.find(s => s.id === 'w1')), { text: written, written: true })
  return draft
}
const DOC = '\\documentclass{article}\n\\begin{document}\nwide old line\n@\n\\end{document}'
const build = compiled => ({ compile: async () => /** @type {any} */ ({ success: true, errors: [], warnings: [], typesetting: [], pageCount: 2, ...compiled }), pdf: async () => /** @type {any} */ (PDF) })
const plan = (...checks) => ({ orders: [{ id: 'w1', checks }], checks: [] })

describe('planner/checks', function () {
  it('checks the source', function () {
    expect(passes('source_contains', { text: 'a_b' }, 'x a_b')).to.equal(true)
    expect(passes('source_contains', { text: 'a_b', absent: true }, 'x a_b')).to.equal(false)
    expect(passes('source_regex', { pattern: '(?i)HELLO' }, 'hello')).to.equal(true)
    expect(passes('env_count', { name: 'figure', equals: 2 }, '\\begin{figure}\\end{figure}\\begin{figure}[h]\\end{figure}%\\begin{figure}')).to.equal(true)
    expect(passes('env_count', { name: 'section', min: 2 }, '\\section{A}\\section*{B}\\subsection{C}')).to.equal(true)
    expect(passes('env_count', { name: 'table', max: 0 }, 'none')).to.equal(true)
    expect(passes('paragraph_count', { equals: 2 }, 'One.\n\nTwo.')).to.equal(true)
    expect(passes('package_loaded', { name: 'graphicx' })).to.equal(true)
    expect(passes('package_loaded', { name: 'minted' })).to.equal(false)
  })

  it('accepts a table with or without the header counted', function () {
    const table = '\\begin{tabular}{cc}h&h\\\\a&b\\\\c&d\\\\\\end{tabular}'
    for (const rows of [2, 3]) expect(passes('table_dims', { rows, cols: 2 }, table)).to.equal(true)
    expect(passes('table_dims', { rows: 4, cols: 2 }, table)).to.equal(false)
  })

  it('checks the PDF', function () {
    expect(passes('pdf_page_count', { min: 2 })).to.equal(true)
    expect(passes('pdf_text_on_page', { text: 'my title', page: 1 })).to.equal(true)
    expect(passes('pdf_text_on_page', { text: 'Even header', parity: 'odd' })).to.equal(false)
    expect(passes('pdf_text_position', { text: 'My Title', position: 'top' })).to.equal(true)
    expect(passes('pdf_font', { family: 'Calibri' })).to.equal(true)
    expect(passes('pdf_font', { family: 'Times New Roman' })).to.equal(false)
  })

  it('always reports compile errors with their line, and then no PDF check', async function () {
    const v = await judge(draftOf(DOC, '\\oops'), plan({ kind: 'pdf_page_count', params: { min: 9 } }), build({ errors: [{ message: 'Undefined control sequence.', file: './main.tex', line: 4 }] }))
    expect(v.failures).to.deep.equal([{ id: 'w1', text: 'compile error: Undefined control sequence. at main.tex:4: \\oops' }])
    expect(v.badness).to.be.above(100)
  })

  it('reports content that is too wide only where the text is new', async function () {
    const wide = line => ({ message: `Overfull \\hbox (25.0pt too wide) in paragraph at lines ${line}--${line}`, file: './main.tex' })
    expect((await judge(draftOf(DOC, 'new'), plan(), build({ typesetting: [wide(3)] }))).failures).to.deep.equal([])
    expect((await judge(draftOf(DOC, 'new'), plan(), build({ typesetting: [wide(4)] }))).failures[0].text).to.include('fit the text width')
  })

  it('reports undefined references only of the text that was written', async function () {
    const warnings = ["Reference `fig:a' on page 1 undefined on input line 4.", "Reference `fig:old' on page 1 undefined on input line 3.", 'There were undefined references.'].map(message => ({ message }))
    const v = await judge(draftOf(DOC, '\\ref{fig:a}'), plan(), build({ warnings }))
    expect(v.failures).to.have.lengthOf(1)
    expect(v.failures[0].text).to.include('fig:a')
  })

  it('a check that cannot be evaluated is not a failure', async function () {
    const v = await judge(draftOf(DOC, 'x'), plan({ kind: 'source_regex', params: { pattern: '(' } }, { kind: 'invented', params: {} }), build({}))
    expect(v.failures).to.deep.equal([])
  })
})
