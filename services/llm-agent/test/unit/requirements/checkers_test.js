// @ts-check
import { expect } from 'chai'
import { countColumns, countRows, runChecks, tableRows, toRegExp } from '../../../app/js/requirements/checkers.js'
import { leaves, RequirementTreeSchema } from '../../../app/js/requirements/schema.js'

const MAIN = String.raw`\documentclass{article}
\usepackage[table]{xcolor}
\usepackage{booktabs, geometry}
\begin{document}
\section{Results}
\begin{tabular}{|c|c|c|}
\toprule
A & B & C \\
\midrule
1 & 2 & 3 \\
4 & 5 & 6 \\
\bottomrule
\end{tabular}
\end{document}`

function env(over = {}) {
  return {
    files: { 'main.tex': MAIN },
    mainPath: 'main.tex',
    compile: async () => ({ success: true, errors: [], warnings: [], typesetting: [], pageCount: 2 }),
    pdf: async () => ({
      fonts: { 0: { family: 'Crlt', size: 12 } },
      fontNames: ['XYZABC+Crlt'],
      pages: [
        { number: 1, height: 1000, width: 800, spans: [{ top: 50, left: 100, width: 300, height: 12, font: '0', text: 'Quarterly Results' }], images: [] },
        { number: 2, height: 1000, width: 800, spans: [{ top: 950, left: 100, width: 300, height: 12, font: '0', text: '1 A footnote' }], images: [] },
      ],
    }),
    ...over,
  }
}

const leaf = (id, kind, params) => ({ id, text: id, check: { kind, params }, children: [] })

describe('requirements/checkers', function () {
  it('unresolved references are the ones LaTeX names (from benchmark runs)', async function () {
    // 40F05998: biblatex with the ieee style on BibTeX prints the summary when
    // every citation resolves; the repair it caused added a second bibliography
    const summary = { message: 'There were undefined references.' }
    const run = async warnings => (await runChecks([leaf('r', 'refs_resolved', {})], env({ compile: async () => ({ success: true, errors: [], warnings, typesetting: [], pageCount: 1 }) })))[0].pass
    expect(await run([summary])).to.equal(true)
    expect(await run([{ message: "Citation 'zzz' on page 1 undefined on input line 1." }, summary])).to.equal(false)
    expect(await run([{ message: "Reference `fig:a' on page 1 undefined on input line 23." }])).to.equal(false)
    for (const page of ['iv', 'A-1', 'B 2']) expect(await run([{ message: `Reference \`fig:a' on page ${page} undefined on input line 23.` }, summary])).to.equal(false)
  })

  it('counts tabular columns and rows', function () {
    expect(countColumns('|c|c|c|')).to.equal(3)
    expect(countColumns('l*{2}{c}p{3cm}@{}')).to.equal(4)
    expect(countRows('\\toprule A&B\\\\ \\midrule 1&2\\\\ 3&4\\\\ \\bottomrule')).to.equal(3)
  })

  it('counts columns whose specs hold braces, options and custom types (from benchmark runs)', function () {
    const colored = '>{\\columncolor{blue!5}\\raggedright\\arraybackslash}p{0.21\\linewidth} '
    expect(countColumns(colored.repeat(4))).to.equal(4) // was 48
    expect(countColumns('ABCD')).to.equal(4) // \newcolumntype letters, was 0
    expect(countColumns('|>{\\ccA}p{0.22\\textwidth}|>{\\ccB}p{0.22\\textwidth}|')).to.equal(2)
    expect(countColumns('l S[table-format=2.3] D{.}{.}{2}')).to.equal(3)
    expect(countColumns('*{2}{*{3}{c}|}')).to.equal(6)
    // counted by multiplication: no million-letter string
    expect(countColumns('*{1000}{*{1000}{c}}')).to.equal(1_000_000)
    expect(countColumns('l{c')).to.equal(0)
  })

  it('counts a longtable header once, without its caption, and no footers (from benchmark runs)', function () {
    // A6F96BAB: caption and rules in the head blocks, two body rows
    const noHeader = '\\caption{Cells}\\label{t}\n\\endfirsthead\n\\hline\n\\endhead\n\\hline\n\\endfoot\n\\hline\n\\endlastfoot\n a&b\\\\ c&d\\\\'
    expect(tableRows(noHeader)).to.equal(2) // was 3
    const withHeader = '\\caption{T}\\tabularnewline\n\\hline\nA&B\\\\\n\\endfirsthead\nA&B\\\\\n\\endhead\nx&y\\\\\n\\endfoot\n1&2\\\\ 3&4\\\\'
    expect(tableRows(withHeader)).to.equal(3)
    expect(countRows('a&b\\tabularnewline c&d\\\\')).to.equal(2)
    expect(countRows('a&b\\tabularnewline[2pt] c&d\\tabularnewline*[1ex]')).to.equal(2)
    expect(countRows('a&b\\\\*[3pt] c&d\\\\ [2pt]')).to.equal(2)
  })

  it('env_count counts sectioning commands, which are not environments (from benchmark runs)', async function () {
    // MAIN has one \section already
    const files = { 'main.tex': MAIN.replace('\\end{document}', '\\section{A}\n\\section*[s]{B}\n% \\section{Old}\n\\subsection% note\n{C}\n\\end{document}') }
    const [sec, sub, fig] = await runChecks(
      [leaf('s', 'env_count', { name: 'section', equals: 3 }), leaf('ss', 'env_count', { name: 'subsection' }), leaf('f', 'env_count', { name: 'figure', min: 0, max: 0 })],
      env({ files })
    )
    expect([sec.pass, sec.evidence]).to.deep.equal([true, '3 section command(s), expected 3..3'])
    expect([sub.pass, fig.pass]).to.deep.equal([true, true])
  })

  it('table_dims passes a table whose rows end with spacing arguments', async function () {
    const files = { 'main.tex': MAIN.replace('\\end{document}', '\\begin{tabular}{ll} a&b\\tabularnewline[2pt] c&d\\\\[2pt]\n\\end{tabular}\n\\end{document}') }
    const [r] = await runChecks([leaf('dims', 'table_dims', { rows: 2, cols: 2, exact: true, any: true })], env({ files }))
    expect(r.pass, r.evidence).to.equal(true)
  })

  it('checks source, packages and tables', async function () {
    const r = await runChecks(
      [
        leaf('pkg', 'package_loaded', { name: 'booktabs' }),
        leaf('nopkg', 'package_loaded', { name: 'siunitx' }),
        leaf('dims', 'table_dims', { rows: 2, cols: 3 }),
        leaf('nohline', 'source_contains', { text: '\\hline', absent: true }),
        leaf('sec', 'source_regex', { pattern: 'Results', anchor: 'sec:1' }),
      ],
      env()
    )
    expect(r.map(x => x.pass)).to.deep.equal([true, false, true, true, true])
  })

  it('checks the PDF: fonts via metric aliases, page, position', async function () {
    const r = await runChecks(
      [
        leaf('font', 'pdf_font', { family: 'Calibri' }),
        leaf('times', 'pdf_font', { family: 'Times New Roman' }),
        leaf('fn', 'pdf_text_on_page', { text: 'A footnote', page: 2 }),
        leaf('top', 'pdf_text_position', { text: 'Quarterly Results', position: 'top' }),
        leaf('pages', 'pdf_page_count', { equals: 2 }),
        leaf('clean', 'compile_clean', {}),
        leaf('layout', 'pdf_no_issue', { issue: 'overflow' }),
      ],
      env()
    )
    expect(r.map(x => x.pass)).to.deep.equal([true, false, true, true, true, true, true])
  })

  it('reports a failing check with evidence instead of throwing', async function () {
    const r = await runChecks(
      [leaf('bad', 'source_regex', { pattern: '(' })],
      env()
    )
    expect(r[0].pass).to.equal(false)
    expect(r[0].evidence).to.include('invalid pattern')
  })

  it('validates trees and keeps only nodes with checks as leaves', function () {
    const tree = RequirementTreeSchema.parse({
      requirements: [
        { id: 'table', text: 'the table', children: [leaf('dims', 'table_dims', { rows: 10, cols: 3 })] },
        { id: 'tone', text: 'make it more formal' },
      ],
    })
    expect(leaves(tree.requirements).map(l => l.id)).to.deep.equal(['dims'])
  })

  it('restricts a scoped source check to its region; a scoped PDF check cannot pass', async function () {
    const scoped = (id, kind, params) => ({ ...leaf(id, kind, params), scope: { path: 'main.tex', anchor: 'preamble' } })
    const r = await runChecks(
      [
        scoped('in', 'source_contains', { text: 'booktabs' }),
        scoped('out', 'source_contains', { text: 'Results' }), // only in the body
        scoped('font', 'pdf_font', { family: 'Calibri' }), // matches document-wide, proves nothing here
        scoped('pkg', 'package_loaded', { name: 'booktabs' }), // project-wide: scope irrelevant
      ],
      env()
    )
    expect(r.map(x => x.pass)).to.deep.equal([true, false, false, true])
    expect(r[2].evidence).to.include('cannot prove')
  })

  it('fails page-level layout checks without SyncTeX instead of passing them', async function () {
    const r = await runChecks([leaf('s', 'pdf_no_issue', { issue: 'stranded_heading' }), leaf('o', 'pdf_no_issue', { issue: 'overflow' })], env())
    expect(r.map(x => x.pass)).to.deep.equal([false, true])
    expect(r[0].evidence).to.include('no SyncTeX')
  })

  it('counts matches, finds any table of a shape, and checks text on odd/even pages', async function () {
    const lt = '\\begin{longtable}{|l|c|}\\caption{T}\\\\ A&B\\\\ \\endfirsthead A&B\\\\ \\endhead 1&2\\\\ 3&4\\\\ \\end{longtable}'
    const files = { 'main.tex': MAIN.replace('\\end{document}', `${lt}\n\\end{document}`) }
    const r = await runChecks(
      [
        leaf('count', 'source_count', { pattern: '\\\\usepackage', min: 2 }),
        leaf('too-few', 'source_count', { pattern: '\\\\includegraphics', min: 1 }),
        leaf('any', 'table_dims', { rows: 2, cols: 2, any: true }), // the longtable: repeated header counted once
        leaf('odd', 'pdf_text_on_page', { text: 'Quarterly Results', parity: 'odd' }),
        leaf('even', 'pdf_text_on_page', { text: 'Quarterly Results', parity: 'even' }),
      ],
      env({ files })
    )
    expect(r.map(x => x.pass)).to.deep.equal([true, false, true, true, false])
    const one = await runChecks([leaf('vacuous', 'pdf_text_on_page', { text: 'X', parity: 'even' })], env({ pdf: async () => ({ fonts: {}, fontNames: [], pages: [{ number: 1, height: 1, width: 1, spans: [] }] }) }))
    expect(one[0]).to.include({ pass: true, evidence: 'the PDF has no even page' })
  })

  it('table_dims: exact counts the header row; otherwise a header on top is allowed', async function () {
    const src = '\\documentclass{article}\\begin{document}\\begin{tabular}{cc}H&H\\\\ 1&2\\\\ 3&4\\\\\\end{tabular}\\end{document}'
    const r = await runChecks([leaf('lenient', 'table_dims', { rows: 2, cols: 2 }), leaf('exact', 'table_dims', { rows: 2, cols: 2, exact: true }), leaf('exact3', 'table_dims', { rows: 3, cols: 2, exact: true })], env({ files: { 'main.tex': src } }))
    expect(r.map(x => x.pass)).to.deep.equal([true, false, true])
  })

  it('reads PCRE inline flags, starred column specs and packages loaded by other packages', async function () {
    expect(toRegExp('(?i)average').test('AVERAGE')).to.equal(true)
    // a "]" first in a class is literal in PCRE (planner-written patterns)
    expect(toRegExp('\\\\fancy(head|foot)\\[[^]]*(LE|RO)').test('\\fancyhead[LE]{x}')).to.equal(true)
    expect(toRegExp('\\[]x').test('[]x')).to.equal(true)
    // the JavaScript idiom [^]* (any character, newlines too) is left alone
    expect(toRegExp('begin[^]*end').test('begin\nx\nend')).to.equal(true)
    expect(toRegExp('[^]*[a-z]').test('\n1a')).to.equal(true)
    expect(countColumns('|>{\\raggedright}p{2cm}|*{9}{>{\\centering}p{\\dimexpr (\\linewidth-2cm)/9}|}')).to.equal(10)
    const files = { 'main.tex': MAIN.replace('\\begin{document}', '\\usepackage{subcaption}\n\\begin{document}') }
    const r = await runChecks([leaf('caption', 'package_loaded', { name: 'caption' }), leaf('re', 'source_regex', { pattern: '(?i)DOCUMENTCLASS' })], env({ files }))
    expect(r.map(x => x.pass)).to.deep.equal([true, true])
  })
})
