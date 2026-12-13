// @ts-check
import { expect } from 'chai'
import { repair } from '../../../app/js/latex/repairs.js'

const fixed = (message, text, document = text) => repair([message], text, document)?.text

describe('latex/repairs', function () {
  it('repairs only what the error allows and what changes something', function () {
    expect(repair(['Undefined control sequence.'], '\\foo[a\\b[1pt]]', '')).to.equal(null)
    expect(repair(['Argument of \\@caption has an extra }.'], '\\caption{plain}', '')).to.equal(null)
  })

  it('puts a pie chart in a picture, where it is defined', function () {
    const document = '\\documentclass{article}\n\\usepackage{tikz, pgf-pie}'
    const inside = '\\begin{tikzpicture}\n\\pie{1/a}\n\\end{tikzpicture}'
    expect(fixed('Undefined control sequence.', `${inside} \\pie[radius=3]{40/Yes, 60/No}`, document)).to.equal(`${inside} \\begin{tikzpicture}\\pie[radius=3]{40/Yes, 60/No}\\end{tikzpicture}`)
    expect(fixed('Undefined control sequence.', '\\pie{40/{\\textbf{Yes}},60/No}', document)).to.equal('\\begin{tikzpicture}\\pie{40/{\\textbf{Yes}},60/No}\\end{tikzpicture}')
    expect(repair(['Undefined control sequence.'], '\\pie{1,2}', '')).to.equal(null)
  })

  it('gives \\ back to the row after a \\centering in a column or a cell', function () {
    const message = "LaTeX Error: There's no line here to end."
    expect(fixed(message, '>{\\centering}p{2cm}')).to.equal('>{\\centering\\arraybackslash}p{2cm}')
    const row = cell => `\\begin{tabular}{ll}\na & ${cell} \\\\\nc & d\n\\end{tabular}`
    // which is the end of the row there, also after a paragraph
    expect(fixed(message, row('\\centering b\\par'))).to.equal(row('\\centering\\arraybackslash b\\par'))
    expect(fixed(message, `${row('b\\par')}\nText.\\par \\\\[2pt]`)).to.equal(`${row('b\\par')}\nText.\\par \\vspace{2pt}`)
    // also after a table in a cell; the end of a table itself is no row
    const nested = `\\begin{tabular}{ll}\n\\begin{tabular}{l}x\\end{tabular} & b\\par \\\\\nc & d\n\\end{tabular}`
    expect(fixed(message, `${nested} \\\\\nText.`)).to.equal(`${nested}\nText.`)
    expect(fixed(message, '% \\end{tabular}\nText.\\par \\\\')).to.equal('% \\end{tabular}\nText.\\par ')
    expect(fixed(message, 'a \\\\ \\hline')).to.equal('a \\tabularnewline \\hline')
    expect(repair([message], '\\centering\na & \\centering\\arraybackslash b', '')).to.equal(null)
  })

  it('lets a caption have a list, once', function () {
    const message = "LaTeX Error: Something's wrong--perhaps a missing \\item."
    expect(repair([message], '\\caption{\\begin{itemize}}', '')).to.deep.equal({ text: '\\caption{\\begin{itemize}}', setup: ['\\captionsetup{singlelinecheck=false}'] })
    expect(repair([message], '\\caption{x}', '\\captionsetup{singlelinecheck=false}')).to.equal(null)
  })

  it('repairs what TeX reports under another name', function () {
    expect(fixed('Missing number, treated as zero.', 'a \\texttt{\\linewidth} and \\parbox{.5\\linewidth}{x}')).to.equal('a \\texttt{\\textbackslash{}linewidth} and \\parbox{.5\\linewidth}{x}')
    expect(fixed('Missing number, treated as zero.', 'the table is \\textwidth wide, \\texttt{\\textbf{word}}')).to.equal('the table is \\texttt{\\textbackslash{}textwidth} wide, \\texttt{\\textbf{word}}')
    expect(fixed('Argument of \\@caption has an extra }.', '\\caption{a\\footnotemark[1]}\\footnotemark[2]')).to.equal('\\caption{a\\protect\\footnotemark[1]}\\footnotemark[2]')
    expect(fixed('LaTeX Error: Missing \\begin{document}.', '\\titleformat{\\section}{}{}{0em}{}[\\titlerule[1pt]]')).to.equal('\\titleformat{\\section}{}{}{0em}{}[{\\titlerule[1pt]}]')
    expect(fixed("Package xcolor Error: Undefined color model `blue!7'.", '\\definecolor{x}{blue!7}\\definecolor{y}{rgb}{0,0,1}')).to.equal('\\colorlet{x}{blue!7}\\definecolor{y}{rgb}{0,0,1}')
    expect(fixed('Package caption Error: itshape undefined.', '\\captionsetup{font=itshape,labelfont=bold}')).to.equal('\\captionsetup{font=it,labelfont=bf}')
    expect(fixed('Illegal parameter number in definition of \\foo.', '\\newcommand{\\foo}{\\renewcommand{\\x}[1]{#1}}\\newcommand{\\y}[1]{#1}')).to.equal('\\newcommand{\\foo}{\\renewcommand{\\x}[1]{##1}}\\newcommand{\\y}[1]{#1}')
    expect(fixed('LaTeX Error: Option clash for package xcolor.', '\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage[table]{xcolor}')).to.equal(
      '\\PassOptionsToPackage{table}{xcolor}\n\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage{xcolor}'
    )
    expect(fixed("LaTeX Error: There's no line here to end.", '{\\large a\\par}\\\\[6pt]')).to.equal('{\\large a\\par}\\vspace{6pt}')
  })
})
