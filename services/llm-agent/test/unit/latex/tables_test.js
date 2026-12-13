// @ts-check
import { expect } from 'chai'
import { breakTable, tableSizes } from '../../../app/js/latex/tables.js'

const size = text => tableSizes(text).map(t => `${t.rows}x${t.cols}`)

describe('latex/tables', function () {
  it('counts rows and columns, without rules', function () {
    expect(size('\\begin{tabular}{|l|c|}\\hline a & b \\\\ \\hline c & \\& \\\\[2pt] \\hline\\end{tabular}')).to.deep.equal(['2x2'])
    expect(size('\\begin{tabularx}{\\textwidth}{*{2}{>{\\centering\\arraybackslash}X} l}\\toprule a & b & c \\\\ \\cmidrule(lr){1-2} d & e & f \\tabularnewline \\bottomrule\\end{tabularx}')).to.deep.equal(['2x3'])
  })

  it('takes a cell in braces for a cell, not for an argument of the table', function () {
    expect(size('\\begin{tabular}{c}{One}\\\\{Two}\\\\\\end{tabular}')).to.deep.equal(['2x1'])
    expect(size('\\begin{tabular*}{5cm}[t]{cc}{One} & 1\\\\{Two} & 2\\\\\\end{tabular*}')).to.deep.equal(['2x2'])
  })

  it('counts merged cells as the columns they span', function () {
    expect(size('\\begin{tabular}{ccc}\\multicolumn{3}{c}{Title} \\\\ \\rowcolor{red} \\multicolumn{2}{c}{a} & b \\\\\\end{tabular}')).to.deep.equal(['2x3'])
  })

  it('counts the header of a longtable once, and neither its caption nor its footers', function () {
    const head = 'A & B \\\\ \\hline'
    expect(size(`\\begin{longtable}{p{2cm}p{2cm}}\\caption{T \\textbf{x}}\\label{t}\\\\ ${head} \\endfirsthead ${head} \\endhead \\multicolumn{2}{r}{next page} \\\\ \\endfoot \\endlastfoot 1 & 2 \\\\ 3 & 4 \\\\ \\end{longtable}`)).to.deep.equal(['3x2'])
  })

  it('does not count what environments inside a cell hold', function () {
    expect(size('\\begin{tabular}{p{2cm}l}\\begin{itemize}\\item a \\begin{aligned}x &= 1 \\\\ y &= 2\\end{aligned}\\end{itemize} & b \\\\\\end{tabular}')).to.deep.equal(['1x2'])
  })

  it('breakTable keeps the settings, and leaves alone what is more than one table', function () {
    const float = (inside, env = 'table') => `\\begin{${env}}[htbp]\n${inside}\n\\end{${env}}`
    const tabularx = '\\begin{tabularx}{\\textwidth}{@{}>{\\bfseries}lX@{}}\na & \\begin{tabular}{l}x\\end{tabular} \\\\\n\\end{tabularx}'
    // the label after the table, a table in a cell, no header to repeat
    expect(breakTable(float(`\\small\n${tabularx}\n\\caption[s]{A {b}}\n\\label{t}\nSource: us.`))).to.equal(
      '{\\small\n\\begin{xltabular}{\\textwidth}{@{}>{\\bfseries}lX@{}}\n\\caption[s]{A {b}}\\label{t}\\\\\n\na & \\begin{tabular}{l}x\\end{tabular} \\\\\n\\end{xltabular}\nSource: us.\\par}'
    )
    // only a first row with a rule under it and rows after it is a header
    const repeats = rows => breakTable(float(`\\begin{tabular}{l}\n${rows}\n\\end{tabular}`))?.includes('\\endhead')
    expect(repeats('\\hline\na \\\\\n\\hline\nb \\\\\n\\hline')).to.equal(true)
    expect(repeats('\\toprule\n\\textbf{Set \\{} & {{{{a}}}} \\\\\n\\midrule\nb \\\\')).to.equal(true)
    expect(repeats('\\toprule\n\\makecell{a\\\\A} \\\\[2pt]\n\\midrule\nb \\\\')).to.equal(true)
    expect(repeats('\\hline\na \\\\\nb \\\\\nc \\\\\n\\hline')).to.equal(false)
    expect(repeats('\\hline\na \\\\\n\\hline')).to.equal(false)
    const tabular = '\\begin{tabular}{l}a\\end{tabular}'
    for (const other of [float(tabular, 'figure'), float(tabular, 'table*'), float(`${tabular}\n${tabular}`), float(`\\resizebox{\\linewidth}{!}{${tabular}}`), float(`\\begin{adjustbox}{}${tabular}\\end{adjustbox}`), float(`${tabular}\\includegraphics{a}\\begin{itemize}\\item a\\end{itemize}`), float('no table')]) {
      expect(breakTable(other), other).to.equal(null)
    }
  })
})
