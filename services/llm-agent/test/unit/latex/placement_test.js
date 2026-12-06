// @ts-check
import { expect } from 'chai'
import { allowedIn, lastColumnAligned, placementViolations } from '../../../app/js/latex/placement.js'

// each case compiled with pdflatex (app/js/scripts/placement-matrix.mjs)
const doc = body => `\\documentclass{article}\n\\usepackage{longtable,caption,subcaption,graphicx,multicol,float}\n\\begin{document}\n${body}\n\\end{document}\n`
const rules = body => placementViolations(doc(body)).map(v => v.rule)
const LT = cell => `\\begin{longtable}{|p{5cm}|}\\hline ${cell}\\\\\\hline\\end{longtable}`

describe('latex/placement', function () {
  it('a float inside a cell, a minipage, a box or a note', function () {
    expect(rules(`\\begin{tabular}{p{5cm}}\\begin{figure}x\\end{figure}\\end{tabular}`)).to.deep.equal(['float'])
    expect(rules(`\\begin{minipage}{4cm}\\begin{table}x\\end{table}\\end{minipage}`)).to.deep.equal(['float'])
    expect(rules(`x\\footnote{\\begin{figure}x\\end{figure}}`)).to.deep.equal(['float'])
    expect(rules(`\\fbox{\\begin{figure}x\\end{figure}}`)).to.deep.equal(['float'])
    // compiles: in running text, a list, columns; [H] with the float package is not a float
    expect(rules(`\\begin{figure}x\\end{figure}\\begin{itemize}\\item\\begin{figure}x\\end{figure}\\end{itemize}`)).to.deep.equal([])
    expect(rules(`\\begin{multicols}{2}\\begin{figure}x\\end{figure}\\end{multicols}`)).to.deep.equal([])
    expect(rules(`\\begin{minipage}{6cm}\\begin{figure}[H]x\\end{figure}\\end{minipage}`)).to.deep.equal([])
  })

  it('sub-figures and \\caption need a float, or a caption type set before them', function () {
    expect(rules(`\\begin{subfigure}{2cm}x\\end{subfigure}`)).to.deep.equal(['subfloat'])
    expect(rules(`\\begin{minipage}{4cm}\\subcaptionbox{A}{x}\\end{minipage}`)).to.deep.equal(['subfloat'])
    expect(rules(`\\begin{minipage}{4cm}x\\caption{A}\\end{minipage}`)).to.deep.equal(['caption'])
    expect(rules(`\\begin{figure}\\begin{subfigure}{2cm}x\\caption{a}\\end{subfigure}\\caption{A}\\end{figure}`)).to.deep.equal([])
    expect(rules(`\\begin{center}\\captionsetup{type=figure}\\subcaptionbox{A}{x}\\caption{F}\\end{center}`)).to.deep.equal([])
    expect(rules(`\\begin{minipage}{4cm}\\makeatletter\\def\\@captype{figure}\\makeatother\\caption{A}\\end{minipage}`)).to.deep.equal([])
    expect(rules(`\\begin{minipage}{4cm}x\\captionof{figure}{A}\\end{minipage}`)).to.deep.equal([])
  })

  it('captions in longtable cells; the table caption as its own row compiles (A6F96BAB, EDCF9E23)', function () {
    expect(rules(LT('x\\captionof{figure}{A}'))).to.deep.equal(['longtable-caption'])
    expect(rules(LT('\\begin{minipage}{4cm}x\\captionof{figure}{A}\\end{minipage}'))).to.deep.equal(['longtable-caption'])
    expect(rules(LT('\\begin{minipage}{4cm}\\subcaptionbox{\\textbf{C1}}{x}\\end{minipage}'))).to.deep.equal(['longtable-caption'])
    expect(rules(LT('x \\captionsetup{type=figure}A'))).to.deep.equal(['longtable-caption'])
    // at the start of a row, before any cell content, it compiles
    expect(rules(LT('\\captionsetup{type=figure}A'))).to.deep.equal([])
    expect(rules(`\\begin{longtable}{|p{5cm}|}\\caption{T}\\\\\\hline x\\\\\\hline\\end{longtable}`)).to.deep.equal([])
    expect(rules(LT('x \\refstepcounter{figure}\\label{f}\\textbf{Figure~\\thefigure: A}'))).to.deep.equal([])
  })

  it('longtable only in one-column running text', function () {
    expect(rules(`\\begin{multicols}{2}\\begin{longtable}{c}x\\\\\\end{longtable}\\end{multicols}`)).to.deep.equal(['longtable-place'])
    expect(rules(`\\begin{tabular}{p{5cm}}\\begin{longtable}{c}x\\\\\\end{longtable}\\end{tabular}`)).to.deep.equal(['longtable-place'])
    expect(rules(`\\twocolumn x\\begin{longtable}{c}x\\\\\\end{longtable}`)).to.deep.equal(['longtable-place'])
    expect(rules(`\\twocolumn x\\onecolumn\\begin{longtable}{c}x\\\\\\end{longtable}`)).to.deep.equal([])
  })

  it('verbatim text inside a command argument', function () {
    expect(rules(`x\\footnote{\\verb|a_b|}`)).to.deep.equal(['verbatim'])
    expect(rules(`\\parbox{5cm}{\\begin{verbatim}\na\n\\end{verbatim}\n}`)).to.deep.equal(['verbatim'])
    expect(rules(`\\begin{tabular}{p{5cm}}\\verb|a_b|\\end{tabular}`)).to.deep.equal([])
    // tikz node text is not a macro argument
    expect(rules(`\\begin{tikzpicture}\\node[text width=4cm]{\\verb|a_b|};\\end{tikzpicture}`)).to.deep.equal([])
  })

  it('\\centering-like declarations in the last cell of a row ended by \\\\', function () {
    const T = (cols, body) => `\\begin{tabular}{${cols}}${body}\\end{tabular}`
    expect(rules(T('p{2cm}p{2cm}', 'a & \\centering b \\\\ \\hline c & d \\\\ '))).to.deep.equal(['cell-alignment'])
    expect(rules(T('p{2cm}>{\\centering}p{2cm}', 'a & b \\\\ \\hline c & d \\\\ '))).to.deep.equal(['cell-alignment'])
    expect(rules(T('*{2}{>{\\raggedright}p{2cm}}', 'a & b \\\\ \\hline c & d \\\\ '))).to.deep.equal(['cell-alignment'])
    for (const ok of [
      T('p{2cm}p{2cm}', '\\centering a & b \\\\ \\hline c & d \\\\ '),
      T('p{2cm}p{2cm}', 'a & \\centering b \\tabularnewline \\hline c & d \\\\ '),
      T('p{2cm}p{2cm}', 'a & \\centering\\arraybackslash b \\\\ \\hline c & d \\\\ '),
      T('p{2cm}p{2cm}', 'a & {\\centering b} \\\\ \\hline c & d \\\\ '),
      T('p{2cm}p{2cm}', 'a & b \\\\ c & \\centering d \\\\ '),
      T('p{2cm}>{\\centering\\arraybackslash}p{2cm}', 'a & b \\\\ \\hline c & d \\\\ '),
    ]) expect(rules(ok), ok).to.deep.equal([])
    expect(lastColumnAligned('{C{2cm}}')).to.equal(null) // a column type the document defines
  })

  it('what the document defines or switches off is not judged (real benchmark documents)', function () {
    // definitions place nothing
    expect(rules(`\\let\\origcaption\\caption\\newcommand{\\fc}[1]{\\caption{#1}}\\providecommand{\\sf}{\\begin{subfigure}{1cm}x\\end{subfigure}}`)).to.deep.equal([])
    // an environment the document defines may be a float
    expect(rules(`\\newfloat{eqfloat}{h}{lop}\\begin{eqfloat}x\\caption{A}\\end{eqfloat}`)).to.deep.equal([])
    expect(rules(`\\iffalse\\caption{kept for tools}\\fi`)).to.deep.equal([])
    // \caption rebound by the document: its own meaning
    expect(rules(LT('\\let\\caption\\origcaption\\captionof{figure}{A}'))).to.deep.equal([])
    // but nothing in a longtable cell escapes longtable's \caption, a
    // redefined figure environment included; and an alias is \caption
    expect(rules(`\\renewenvironment{figure}{}{}${LT('\\begin{figure}x\\captionof{figure}{A}\\end{figure}')}`)).to.deep.equal(['longtable-caption'])
    expect(rules(`\\let\\docCaption\\caption${LT('x\\docCaption{A}')}`)).to.deep.equal(['longtable-caption'])
  })

  it('judges the document\'s own commands where they are used (r580: \\figcell in longtable cells)', function () {
    const fig = '\\newcommand{\\figcell}[2]{\\begin{minipage}{2cm}x\\captionof{figure}{#2}\\end{minipage}}\n'
    const v = placementViolations(doc(`${fig}\\begin{longtable}{cc}\n\\figcell{a}{A} & \\figcell{b}{B}\\\\\n\\end{longtable}`))
    expect(v.map(x => [x.rule, x.line])).to.deep.equal([['longtable-caption', 6], ['longtable-caption', 6]])
    // the same command in running text compiles; a float command in a cell does not
    expect(rules(`${fig}\\figcell{a}{A}`)).to.deep.equal([])
    const float = '\\newcommand{\\onefig}[1]{\\begin{figure}\\caption{#1}\\end{figure}}'
    expect(rules(`${float}\\onefig{A}`)).to.deep.equal([])
    expect(rules(`${float}\\begin{tabular}{p{3cm}}\\onefig{A}\\end{tabular}`)).to.deep.equal(['float'])
  })

  it('review cases: spaced arguments, macro arguments, unused and later definitions, closed caption types', function () {
    // TeX skips spaces before an environment's arguments
    expect(rules(`\\begin{longtable} {c}\\caption{T}\\\\x\\\\\\end{longtable}`)).to.deep.equal([])
    // a command's arguments go where its #n are
    const myfig = '\\newcommand{\\myfigure}[1]{\\begin{figure}#1\\end{figure}}'
    expect(rules(`${myfig}\\myfigure{\\caption{A}}`)).to.deep.equal([])
    expect(rules(`\\newcommand{\\cap}[2][x]{\\begin{figure}#2\\end{figure}}\\cap[y]{\\caption{A}}\\cap{\\caption{B}}`)).to.deep.equal([])
    // a definition never used switches nothing
    expect(rules(`\\newcommand{\\startcolumns}{\\twocolumn}\\begin{longtable}{c}x\\\\\\end{longtable}`)).to.deep.equal([])
    expect(rules(`\\newcommand{\\startcolumns}{\\twocolumn}\\startcolumns\\begin{longtable}{c}x\\\\\\end{longtable}`)).to.deep.equal(['longtable-place'])
    // a caption type ends with the environment that set it
    expect(rules(`\\begin{minipage}{4cm}\\captionsetup{type=figure}x\\end{minipage}\\caption{A}`)).to.deep.equal(['caption'])
    expect(rules(`{\\captionsetup{type=figure}\\caption{A}}`)).to.deep.equal([])
    // each use is judged with the definition in force there
    expect(rules(`\\newcommand{\\x}{text}\\x\\renewcommand{\\x}{\\caption{A}}\\begin{figure}\\x\\end{figure}`)).to.deep.equal([])
    expect(rules(`\\x\\newcommand{\\x}{\\caption{A}}`)).to.deep.equal([])
  })

  it('reports the line, the container and what to write instead', function () {
    const [v] = placementViolations(doc(LT('x\n\\captionof{figure}{A}')))
    expect(v.line).to.equal(5)
    expect(v.message).to.include('\\captionof inside \\begin{longtable}').and.include('\\refstepcounter{figure}')
  })

  it('allowedIn decides a feature construct in a container with the same rules', function () {
    expect(allowedIn('float', 'cell').ok).to.equal(false)
    expect(allowedIn('captionof', 'cell').ok).to.equal(true)
    expect(allowedIn('captionof', 'longtable cell').rule?.id).to.equal('longtable-caption')
    expect(allowedIn('caption', 'columns').ok).to.equal(true)
    expect(allowedIn('longtable', 'columns').ok).to.equal(false)
  })
})
