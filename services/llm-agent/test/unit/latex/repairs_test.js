// @ts-check
import { expect } from 'chai'
import { repairsOf } from '../../../app/js/latex/repairs.js'

const texts = (message, text, document = text) => repairsOf(message, text, document).map(r => r.setup ?? r.text)

describe('latex/repairs', function () {
  it('proposes only what the error allows and what changes something', function () {
    expect(texts('Undefined control sequence.', '\\foo')).to.deep.equal([])
    expect(texts('Argument of \\@caption has an extra }.', '\\caption{plain}')).to.deep.equal([])
  })

  it('keeps \\captionof working in the cells of a longtable', function () {
    const table = '\\begin{longtable}{p{3cm}}\n\\captionof{figure}{x}\\\\\n\\end{longtable}'
    const [setup] = texts('Misplaced \\noalign.', table)
    expect(setup).to.include('\\let\\caption\\floatcaption')
    // not twice
    expect(texts('Misplaced \\noalign.', table, setup)).to.not.include(setup)
  })

  it('repairs what TeX reports under another name', function () {
    expect(texts('Missing number, treated as zero.', 'a \\texttt{\\linewidth} and \\parbox{.5\\linewidth}{x}')).to.include('a \\texttt{\\textbackslash{}linewidth} and \\parbox{.5\\linewidth}{x}')
    expect(texts('Argument of \\@caption has an extra }.', '\\caption{a\\footnotemark[1]}\\footnotemark[2]')).to.include('\\caption{a\\protect\\footnotemark[1]}\\footnotemark[2]')
    expect(texts('LaTeX Error: Missing \\begin{document}.', '\\titleformat{\\section}{}{}{0em}{}[\\titlerule[1pt]]')).to.deep.equal(['\\titleformat{\\section}{}{}{0em}{}[{\\titlerule[1pt]}]'])
    expect(texts("Package xcolor Error: Undefined color model `blue!7'.", '\\definecolor{x}{blue!7}\\definecolor{y}{rgb}{0,0,1}')).to.deep.equal(['\\colorlet{x}{blue!7}\\definecolor{y}{rgb}{0,0,1}'])
    expect(texts('Package caption Error: itshape undefined.', '\\captionsetup{font=itshape,labelfont=bold}')).to.deep.equal(['\\captionsetup{font=it,labelfont=bf}'])
    expect(texts('Illegal parameter number in definition of \\foo.', '\\newcommand{\\foo}{\\renewcommand{\\x}[1]{#1}}\\newcommand{\\y}[1]{#1}')).to.deep.equal(['\\newcommand{\\foo}{\\renewcommand{\\x}[1]{##1}}\\newcommand{\\y}[1]{#1}'])
    expect(texts("LaTeX Error: There's no line here to end.", '{\\large a\\par}\\\\[6pt]')).to.include('{\\large a\\par}\\vspace{6pt}')
  })
})
