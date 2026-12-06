// @ts-check
import { expect } from 'chai'
import { tableSizes } from '../../../app/js/latex/tables.js'

const size = text => tableSizes(text).map(t => `${t.rows}x${t.cols}`)

describe('latex/tables', function () {
  it('counts rows and columns, without rules', function () {
    expect(size('\\begin{tabular}{|l|c|}\\hline a & b \\\\ \\hline c & \\& \\\\[2pt] \\hline\\end{tabular}')).to.deep.equal(['2x2'])
    expect(size('\\begin{tabularx}{\\textwidth}{*{2}{>{\\centering\\arraybackslash}X} l}\\toprule a & b & c \\\\ \\cmidrule(lr){1-2} d & e & f \\tabularnewline \\bottomrule\\end{tabularx}')).to.deep.equal(['2x3'])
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
})
