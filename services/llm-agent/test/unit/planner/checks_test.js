// @ts-check
import fs from 'node:fs'
import { expect } from 'chai'
import { CHECKS, howToFit, judge, printedText } from '../../../app/js/planner/checks.js'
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
const plan = (...checks) => /** @type {any} */ ({ orders: [{ id: 'w1', checks, keep: [], delete: [], change: true }], checks: [] })

describe('planner/checks', function () {
  it('a figure taller than the page does not fit, unless it was there before', async function () {
    const tall = line => ({ warnings: [{ message: `Float too large for page by 204.1479pt on input line ${line}.`, file: './main.tex', line }] })
    const figure = '\\begin{figure}\n\\begin{tabular}{l}a\\end{tabular}\n\\caption{Panels}\n\\end{figure}'
    const { failures } = await judge(draftOf(DOC, figure), plan(), build(tall(7)))
    expect(failures).to.have.lengthOf(1)
    expect(failures[0]).to.include({ fact: 'fits', id: 'w1', box: null })
    // not by much: code can scale it, unless it has an adjustbox already
    const low = { warnings: [{ message: 'Float too large for page by 120.5pt on input line 7.', file: './main.tex', line: 7 }] }
    expect((await judge(draftOf(DOC, figure), plan(), build(low))).failures[0].box).to.equal(figure)
    const boxed = figure.replace('\\begin{tabular}{l}a\\end{tabular}', '\\begin{adjustbox}{}a\\end{adjustbox}')
    expect((await judge(draftOf(DOC, boxed), plan(), build(low))).failures[0].box).to.equal(null)
    expect(failures[0].text).to.include('must fit the page. Found: 204pt too high at main.tex:4').and.include('Split it in two')
    // only the table inside it was ordered: it is for that writer
    const inside = await judge(draftOf(DOC.replace('@', '\\begin{figure}\n@\n\\end{figure}'), 'a tall table'), plan(), build(tall(6)))
    expect(inside.failures.map(f => f.id)).to.deep.equal(['w1'])
    const old = DOC.replace('wide old line', figure)
    expect((await judge(draftOf(old, 'new'), plan(), build(tall(6)))).failures).to.deep.equal([])
  })

  it('checks the source', function () {
    expect(passes('source_contains', { text: 'a_b' }, 'x a_b')).to.equal(true)
    expect(passes('source_contains', { text: 'a_b', absent: true }, 'x a_b')).to.equal(false)
    expect(passes('source_regex', { pattern: '(?i)HELLO' }, 'hello')).to.equal(true)
    // a pattern that backtracks for minutes is given up
    expect(() => passes('source_regex', { pattern: '(a+)+$' }, `${'a'.repeat(40)}b`)).to.throw('timed out')
    expect(passes('env_count', { name: 'figure', equals: 2 }, '\\begin{figure}\\end{figure}\\begin{figure}[h]\\end{figure}%\\begin{figure}')).to.equal(true)
    expect(passes('env_count', { name: 'section', min: 2 }, '\\section{A}\\section*{B}\\subsection{C}')).to.equal(true)
    expect(passes('env_count', { name: 'table', max: 0 }, 'none')).to.equal(true)
    // a table and a figure as a reader counts them, however they are built
    const count = (name, text) => CHECKS.env_count.run({ name, min: 0 }, /** @type {any} */ ({ text }))[1]
    expect(count('table', '\\begin{longtable}{l}\na\n\\end{longtable}')).to.equal('there are 1')
    expect(count('table', '\\begin{table}\n\\begin{tabular}{l}\na\n\\end{tabular}\n\\end{table}\n\\begin{tabular}{l}\nb\n\\end{tabular}')).to.equal('there are 2')
    const cell = '\\includegraphics{x}\\refstepcounter{figure}\\label{f}'
    expect(count('figure', `\\begin{longtable}{ll}\n${cell} & ${cell} \\\\\n\\end{longtable}`)).to.equal('there are 2')
    expect(count('figure', '\\begin{figure}\n\\begin{subfigure}{a}\\end{subfigure}\\captionof{figure}{c}\n\\end{figure}')).to.equal('there are 1')
    expect(passes('paragraph_count', { equals: 2 }, 'One.\n\nTwo.')).to.equal(true)
    expect(passes('package_loaded', { name: 'graphicx' })).to.equal(true)
    expect(passes('package_loaded', { name: 'minted' })).to.equal(false)
  })

  it('accepts a table with or without the header counted', function () {
    const table = '\\begin{tabular}{cc}h&h\\\\a&b\\\\c&d\\\\\\end{tabular}'
    for (const rows of [2, 3]) expect(passes('table_dims', { rows, cols: 2 }, table)).to.equal(true)
    expect(passes('table_dims', { rows: 4, cols: 2 }, table)).to.equal(false)
  })

  it('checks the relative widths of the columns', function () {
    const w = [1, 1.5, 1]
    expect(passes('column_widths', { ratios: w }, '\\begin{tabular}{p{2cm}p{3cm}p{2cm}}a\\end{tabular}')).to.equal(true)
    expect(passes('column_widths', { ratios: w }, '\\begin{tabularx}{\\linewidth}{X>{\\hsize=1.5\\hsize}XX}a\\end{tabularx}')).to.equal(true)
    expect(passes('column_widths', { ratios: w }, '\\begin{tblr}{colspec={X[1]X[1.5]X[1]}}a\\end{tblr}')).to.equal(true)
    // equal columns, and columns as wide as their text
    expect(passes('column_widths', { ratios: w }, '\\begin{tabularx}{\\linewidth}{XXX}a\\end{tabularx}')).to.equal(false)
    const padded = n => `>{\\raggedright}p{\\dimexpr ${n}\\linewidth-2\\tabcolsep\\relax}`
    expect(passes('column_widths', { ratios: w }, `\\begin{tabular}{@{}${padded(0.2)}${padded(0.3)}${padded(0.2)}@{}}a\\end{tabular}`)).to.equal(true)
    expect(passes('column_widths', { ratios: [1, 1] }, '\\begin{tabular}{p{\\linewidth}p{\\dimexpr\\linewidth-4cm\\relax}}a\\end{tabular}')).to.equal(false)
    expect(passes('column_widths', { ratios: w }, '\\begin{tabular}{lcc}a\\end{tabular}')).to.equal(false)
  })

  it('counts a command that takes no argument, and not its name where its style is set', function () {
    const toc = { name: 'tableofcontents', equals: 1 }
    expect(passes('env_count', toc, '\\tableofcontents\n\\newpage')).to.equal(true)
    expect(passes('env_count', toc, 'no contents')).to.equal(false)
    expect(passes('env_count', toc, '\\tableofcontentsname')).to.equal(false)
    expect(passes('env_count', { name: 'section', equals: 2 }, '\\titleformat{\\section}{\\bfseries}{}{0pt}{}\n\\section{a}\n\\section*[b]{b}\n\\subsection{c}')).to.equal(true)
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
    // the log reports it twice: it is one failure
    const error = { message: 'Undefined control sequence.', file: './main.tex', line: 4 }
    const v = await judge(draftOf(DOC, '\\oops'), plan({ kind: 'pdf_page_count', params: { min: 9 } }), build({ errors: [error, { ...error }] }))
    expect(v.failures).to.deep.equal([{ fact: 'compiles', id: 'w1', message: 'Undefined control sequence.', canRepair: false, packages: [], text: 'compile error: Undefined control sequence. at main.tex:4: \\oops' }])
    expect(v.broken).to.equal(1)
  })

  it('gives a writer the error in its text, not what that error did elsewhere', async function () {
    // C98A3830: \footnote in a \caption of figurepanel.tex; TeX then reports an \iffalse left open at
    // its \input, and errors with no line, which went to the writers of other regions
    const draft = new Draft(/** @type {any} */ (makeCtx()), [
      { path: 'main.tex', docId: 'm', content: '\\documentclass{article}\n\\begin{document}\nold\n\\input{panel}\n\\end{document}' },
      { path: 'panel.tex', docId: 'p', content: 'old' },
    ])
    draft.cut(draft.files[0], [{ id: 'w1', from: 33, to: 52 }])
    draft.cut(draft.files[1], [{ id: 'w2', from: 0, to: 3 }])
    const errors = [
      { message: 'Argument of \\@caption has an extra }.', file: './panel.tex', line: 1 },
      { message: 'Incomplete \\iffalse; all text was ignored after line 1.', file: './main.tex', line: 4 },
      { message: 'File ended while scanning definition of \\reserved@a.', file: './main.tex', line: null },
    ]
    const failures = (await judge(draft, /** @type {any} */ ({ orders: [{ id: 'w1', checks: [], keep: [], delete: [] }, { id: 'w2', checks: [], keep: [], delete: [] }], checks: [] }), build({ errors }))).failures
    expect(failures).to.have.lengthOf(1)
    expect(failures[0]).to.include({ fact: 'compiles', id: 'w2' })
    expect(failures[0].text).to.include('Argument of \\@caption has an extra }')
    // a file that loads itself: its error is on that \input, and it is still reported
    const self = { message: 'TeX capacity exceeded, sorry [text input levels=15].', file: './panel.tex', line: 1 }
    const loop = new Draft(/** @type {any} */ (makeCtx()), [{ path: 'main.tex', docId: 'm', content: '\\documentclass{article}\n\\begin{document}\n\\input{panel}\n\\end{document}' }, { path: 'panel.tex', docId: 'p', content: '\\input{panel}' }])
    expect((await judge(loop, /** @type {any} */ ({ orders: [], checks: [] }), build({ errors: [self] }))).failures.filter(f => f.fact === 'compiles')).to.have.lengthOf(1)
    // alone, an error with no line is still reported
    const alone = (await judge(draft, /** @type {any} */ ({ orders: [], checks: [] }), build({ errors: [errors[2]] }))).failures
    expect(alone).to.have.lengthOf(1)
  })

  it('reports content that is too wide only where the text is new', async function () {
    const wide = line => ({ message: `Overfull \\hbox (25.0pt too wide) in paragraph at lines ${line}--${line}`, file: './main.tex' })
    expect((await judge(draftOf(DOC, 'new'), plan(), build({ typesetting: [wide(3)] }))).failures).to.deep.equal([])
    expect((await judge(draftOf(DOC, 'new'), plan(), build({ typesetting: [wide(4)] }))).failures[0].text).to.include('fit the text width')
  })

  it('takes no report on the caption of a longtable for a box too wide', async function () {
    // B3AD614A: with \LTleft and \LTright fixed, TeX reports the caption row as the text width too wide; it wraps and fits
    const table = '\\begin{longtable}{l}\n\\caption{C}\\\\\na \\\\\n\\end{longtable}'
    const at = line => [{ message: `Overfull \\hbox (345.0pt too wide) detected at line ${line}`, file: './main.tex' }]
    expect((await judge(draftOf(DOC, table), plan(), build({ typesetting: at(5) }))).failures).to.deep.equal([])
    expect((await judge(draftOf(DOC, table), plan(), build({ typesetting: at(6) }))).failures).to.have.lengthOf(1)
    // a word in the caption that cannot wrap is too wide for real
    const inCaption = [{ message: 'Overfull \\hbox (357.6pt too wide) in paragraph at lines 5--5', file: './main.tex' }]
    expect((await judge(draftOf(DOC, table), plan(), build({ typesetting: inCaption }))).failures).to.have.lengthOf(1)
  })

  it('allows a table or a drawing less than text', async function () {
    const typesetting = [{ message: 'Overfull \\hbox (7.8pt too wide) in paragraph at lines 4--6', file: './main.tex' }]
    expect((await judge(draftOf(DOC, 'a\nb\nc'), plan(), build({ typesetting }))).failures).to.deep.equal([])
    const box = '\\begin{tabular}{l}\na\n\\end{tabular}'
    expect((await judge(draftOf(DOC, box), plan(), build({ typesetting }))).failures[0]).to.include({ fact: 'fits', id: 'w1', box })
  })

  it('reports the labels of a written drawing that sit on a line', async function () {
    const drawing = '\\begin{tikzpicture}\\draw (0,0) -- (2,0); \\node at (1,0) {Sensor}; \\node at (3,0) {Clear};\\end{tikzpicture}'
    const pdf = { ...PDF, pages: [{ number: 1, height: 100, spans: [{ text: 'Sensor', top: 50, drawnUnder: true }, { text: 'Clear', top: 50 }, { text: 'wide old line', top: 20, drawnUnder: true }] }] }
    const failures = (await judge(draftOf(DOC, drawing), plan(), { ...build({}), pdf: async () => /** @type {any} */ (pdf) })).failures
    expect(failures).to.have.lengthOf(1)
    expect(failures[0]).to.include({ fact: 'fits', id: 'w1' })
    expect(failures[0].text).to.include('"Sensor" (page 1)').and.not.include('Clear')
  })

  it('gives a label on a line to its own drawing, when two have it', async function () {
    const two = DOC.replace('wide old line', '\\begin{tikzpicture}\\node {Sensor};\\end{tikzpicture}')
    const drawing = '\\begin{tikzpicture}\\draw (0,0) -- (2,0); \\node at (1,0) {Sensor};\\end{tikzpicture}'
    const spans = drawn => [{ text: 'Sensor', top: 10 }, { text: 'Sensor', top: 60, drawnUnder: drawn }]
    const pdf = drawn => ({ ...PDF, pages: [{ number: 1, height: 100, spans: spans(drawn) }] })
    const run = async drawn => (await judge(draftOf(two, drawing), plan(), { ...build({}), pdf: async () => /** @type {any} */ (pdf(drawn)) })).failures
    // without SyncTeX it cannot tell which one it is, and says nothing
    expect(await run(true)).to.deep.equal([])
    expect(await run(false)).to.deep.equal([])
  })

  it('gives a label on a line to the drawing on its page', async function () {
    // real pdflatex SyncTeX: "Sensor" in a drawing on page 1, and in the one written on page 2
    const { tex, synctex } = JSON.parse(fs.readFileSync(new URL('../pdf/fixtures/two-drawings.json', import.meta.url), 'utf8'))
    const written = tex.split('\n')[5]
    const draft = draftOf(tex.replace(written, '@'), written)
    const pdf = page => ({ ...PDF, synctex, pages: [1, 2].map(number => ({ number, height: 100, spans: [{ text: 'Sensor', top: 50, drawnUnder: number === page }] })) })
    const run = async page => (await judge(draft, plan(), { ...build({}), pdf: async () => /** @type {any} */ (pdf(page)) })).failures
    expect((await run(2))[0]?.text).to.include('"Sensor" (page 2)')
    // on page 1 it is a drawing nobody wrote
    expect(await run(1)).to.deep.equal([])
  })

  it('reports undefined references only of the text that was written', async function () {
    const warnings = ["Reference `fig:a' on page 1 undefined on input line 4.", "Reference `fig:old' on page 1 undefined on input line 3.", 'There were undefined references.'].map(message => ({ message }))
    const v = await judge(draftOf(DOC, '\\ref{fig:a}'), plan(), build({ warnings }))
    expect(v.failures).to.have.lengthOf(1)
    expect(v.failures[0].text).to.include('fig:a')
  })

  it('does not blame the writer for a citation the project never had', async function () {
    const failures = async (before, after, bib = '') => {
      const draft = new Draft(/** @type {any} */ (makeCtx()), [{ path: 'main.tex', docId: 'd', content: before }, { path: 'refs.bib', docId: 'b', content: bib }])
      draft.cut(draft.files[0], [{ id: 'w1', from: 0, to: before.length }])
      Object.assign(draft.segments[0], { text: after, written: true })
      return (await judge(draft, plan(), build({ warnings: [{ message: "Citation `todo' on page 1 undefined on input line 1.", file: 'main.tex' }] }))).failures
    }
    expect(await failures('Old \\cite{a, todo}.', 'New \\cite{todo}.')).to.deep.equal([])
    for (const old of ['\\citep[see][p.~2]{todo}', '\\crefrange{a}{todo}', '\\parencites[1]{a}[2]{b, todo}', '\\Cref{todo}']) expect(await failures(`Old ${old}.`, 'New \\cite{todo}.'), old).to.deep.equal([])
    expect(await failures('Old.', 'New \\cite{todo}.')).to.have.lengthOf(1)
    for (const other of ['\\includegraphics{todo}', '\\href{todo}{x}', '\\crefname{todo}{a}{todo}', '\\cite{a} {todo}']) expect(await failures(other, 'New \\cite{todo}.'), other).to.have.lengthOf(1)
    // it was there, and the writer took it away
    expect(await failures('Old \\cite{todo}. \\bibitem{todo} T.', 'New \\cite{todo}.')).to.have.lengthOf(1)
    expect(await failures('Old \\ref{todo}. \\label{todo}', 'New \\ref{todo}.')).to.have.lengthOf(1)
    expect(await failures('Old \\cite{todo}.', 'New \\cite{todo}.', '@book{todo, title={T}}')).to.have.lengthOf(1)
  })

  it('finds an undefined reference by its line, and quotes it, not by a key found anywhere', async function () {
    // EA386585: "use \cref or \eqref" in prose is a reference to `o', which every region's text contains
    const draft = draftOf(DOC, 'They use \\cref or \\eqref.')
    const warnings = [{ message: "Reference `o' on page 1 undefined on input line 4.", file: './main.tex' }]
    const v = await judge(draft, plan(), build({ warnings }))
    expect(v.failures).to.have.lengthOf(1)
    expect(v.failures[0]).to.include({ id: 'w1' })
    expect(v.failures[0].text).to.include('at main.tex:4: They use \\cref or \\eqref.')
    // on a line no region wrote, a key that is no argument belongs to nobody
    expect((await judge(draft, plan(), build({ warnings: [{ ...warnings[0], message: "Reference `o' on page 1 undefined on input line 3." }] }))).failures).to.deep.equal([])
  })

  it('a check that cannot be evaluated is not a failure', async function () {
    const v = await judge(draftOf(DOC, 'x'), plan({ kind: 'source_regex', params: { pattern: '(' } }, { kind: 'invented', params: {} }), build({}))
    expect(v.failures).to.deep.equal([])
  })

  // the student's thesis, turn 18: two paragraphs that had to stay were swapped,
  // and a third was written over with another one
  it('counts every way to build a table towards at least, and only the environment named towards at most', function () {
    const long = '\\begin{longtable}{ll}\na & b \\\\\n\\end{longtable}'
    const float = '\\begin{table}\n\\begin{tabular}{ll}\na & b \\\\\n\\end{tabular}\n\\end{table}'
    const count = (params, text) => CHECKS.env_count.run({ name: 'table', ...params }, /** @type {any} */ ({ text }))[0]
    expect(count({ min: 1 }, long)).to.equal(true)
    expect(count({ max: 0 }, long)).to.equal(true)
    expect(count({ max: 0 }, float)).to.equal(false)
    expect(count({ equals: 1 }, float)).to.equal(true)
    expect(count({ equals: 1 }, long)).to.equal(true)
    expect(count({ equals: 1 }, `${long}\n${long}`)).to.equal(false)
    expect(count({ min: 1 }, 'no table')).to.equal(false)
  })

  it('measures on how many pages a region is printed, from SyncTeX', async function () {
    // fixtures/page-breaks.json: the paragraph of line 12 runs over pages 2 and 3 (its glue is on
    // line 12; its rows on blank line 13, where TeX broke it into lines, which the region takes too)
    const { tex, pdf } = JSON.parse(fs.readFileSync(new URL('../pdf/fixtures/page-breaks.json', import.meta.url), 'utf8'))
    const lines = tex.split('\n')
    const paragraph = lines[11]
    const doc = [...lines.slice(0, 11), '@', ...lines.slice(12)].join('\n')
    const failures = async check => (await judge(draftOf(doc, paragraph), plan(check), { ...build({}), pdf: async () => pdf })).failures.filter(f => f.fact === 'meets-checks')
    expect(await failures({ kind: 'pdf_spans', params: { min: 2 } })).to.deep.equal([])
    const [one] = await failures({ kind: 'pdf_spans', params: { max: 1 } })
    expect(one.text).to.include('it is printed on page(s) 2, 3')
    expect(CHECKS.pdf_spans.run({ min: 2 }, /** @type {any} */ ({ pdf, region: null }))[0]).to.equal(true)
  })

  it('says what in a row is too wide, as TeX shows it', function () {
    // the lines a real pdflatex log has after "Overfull \hbox ... in paragraph"
    const image = '[]|[]| \n []'
    const word = '[]|\\OT1/cmr/m/n/10 Averyveryverylongunbreakablewordthatsticksout| \n []'
    expect(printedText(image)).to.equal('')
    expect(printedText(word)).to.equal('Averyveryverylongunbreakablewordthatsticksout')
    const lines = ['\\begin{longtable}{p{2cm}p{2.2cm}}', 'A & \\includegraphics[width=3cm]{example-image} \\\\', '\\end{longtable}']
    const fit = printed => howToFit({ lines, from: 2, to: 2, high: false, whole: false, printed })
    expect(fit(image)).to.include('a box (an image, a rule or a parbox) is wider than its column')
    expect(fit(word)).to.include('could not break "Averyveryverylongunbreakablewordthatsticksout"')
    expect(fit('')).to.include('such as a word that cannot be broken')
  })

  it('says a whole table of wrapping columns is too wide by how much, and blames l, c, r only when it has them', function () {
    const whole = spec => howToFit({ lines: [`\\begin{longtable}{${spec}}`, 'a & b \\\\', '\\end{longtable}'], from: 1, to: 1, high: false, whole: true, printed: '', pt: 6.4 })
    expect(whole('|A|B|C|D|')).to.include('6pt wider than the text').and.not.include('l, c and r')
    expect(whole('>{\\raggedright\\arraybackslash}p{3cm}*{2}{p{2cm}}')).to.include('6pt wider')
    expect(whole('lcc')).to.include('l, c and r columns never wrap')
    expect(whole('p{2cm}l')).to.include('l, c and r columns never wrap')
    expect(whole('*{3}{l}')).to.include('l, c and r columns never wrap')
    expect(whole('*{3}{>{\\centering}p{2cm}}')).to.include('6pt wider')
  })

  describe('the old text', function () {
    const [A, B, C] = ['The first study compares', 'A second survey lists', 'The battery lasts'].map(t => `${t} ${'something that fills a long paragraph of the thesis '.repeat(5)}end.`)
    const order = (id, more = {}) => ({ id, checks: [], keep: [], delete: [], change: true, ...more })
    /** @param {Record<string, string>} texts  what is in a, b and c now */
    const facts = async (texts, ...orders) => {
      const content = `${A}\n\n${B}\n\n${C}\n`
      const draft = new Draft(/** @type {any} */ (makeCtx()), [{ path: 'main.tex', docId: 'd', content }])
      const cut = (id, text) => ({ id, from: content.indexOf(text), to: content.indexOf(text) + text.length })
      draft.cut(draft.files[0], [cut('a', A), cut('b', B), cut('c', C)])
      for (const s of draft.segments) if (s.id && s.id in texts) Object.assign(s, { text: texts[s.id], written: true })
      const { failures } = await judge(draft, /** @type {any} */ ({ orders, checks: [] }), build({}))
      return failures.map(f => `${f.fact} ${f.id}`)
    }

    it('must be kept where it was: not swapped, nor written over', async function () {
      const orders = [order('a', { keep: [A] }), order('b', { keep: [B] }), order('c', { keep: [C] })]
      expect(await facts({ a: `${A}\n\nNew.`, b: `New.\n\n${B.replaceAll(' ', '\n')}`, c: `${C} New.` }, ...orders)).to.deep.equal([])
      expect(await facts({ a: `${B}\n\nNew.`, b: `${A}\n\nNew.`, c: `${C} New.` }, ...orders)).to.deep.equal(['kept a', 'kept b'])
      expect(await facts({ c: `${A}\n\nNew.` }, orders[2])).to.deep.equal(['kept c', 'kept c'])
      // also when the plan names no text to keep
      expect(await facts({ c: `${A}\n\nNew.` }, order('c'))).to.deep.equal(['kept c'])
    })

    it('may get more options in its class, and lose none', async function () {
      const keeps = (now, kept) => facts({ a: now }, order('a', { keep: [kept] }))
      expect(await keeps('\\documentclass[letterpaper, twoside]{article} New.', '\\documentclass{article}')).to.deep.equal([])
      expect(await keeps('\\documentclass[12pt,twoside]{article}\n\\usepackage{a} New.', '\\documentclass[12pt]{article}\n\\usepackage{a}')).to.deep.equal([])
      const old = '% \\documentclass{report}\n'
      expect(await keeps(`${old}\\documentclass[twoside]{article}`, `${old}\\documentclass{article}`)).to.deep.equal([])
      for (const now of ['[twoside]{article}', '[12pt]{report}', '{article}']) expect(await keeps(`\\documentclass${now}`, '\\documentclass[12pt]{article}'), now).to.deep.equal(['kept a'])
    })

    it('must have changed, more than its spaces', async function () {
      expect(await facts({ a: A.replace(' ', '\n') }, order('a'))).to.deep.equal(['changed a'])
      expect(await facts({}, order('a'), order('b', { change: false }))).to.deep.equal(['changed a'])
      expect(await facts({ a: `${A}!` }, order('a'))).to.deep.equal([])
    })

    it('must be gone, and not only moved', async function () {
      const orders = [order('a', { delete: [A] }), order('b')]
      expect(await facts({ a: '', b: 'New.' }, ...orders)).to.deep.equal([])
      expect(await facts({ a: `New. ${A}`, b: 'New.' }, ...orders)).to.deep.equal(['deleted a'])
      expect(await facts({ a: '', b: `${B} ${A}` }, ...orders)).to.deep.equal(['deleted a'])
    })
  })
})
