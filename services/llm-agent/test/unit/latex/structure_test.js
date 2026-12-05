// @ts-check
import { expect } from 'chai'
import {
  listAnchors,
  maskComments,
  resolveAnchor,
} from '../../../app/js/latex/structure.js'

const DOC = String.raw`\documentclass{article}
\usepackage{amsmath} % \section{not a heading}
\begin{document}
\section{Intro}
First paragraph line one.
Line two.

Second paragraph 50\% done.
\begin{figure}[t]
  \centering
\end{figure}
After figure.
\subsection{Details}
Detail text.
\section{End}
Last.
\end{document}
`

/** @param {string} id */
const text = id => {
  const a = resolveAnchor(DOC, id)
  return a ? DOC.slice(a.from, a.to) : null
}

describe('latex/structure', function () {
  it('masks comments but keeps escaped percent and offsets', function () {
    const masked = maskComments('a 50\\% b % c\nd')
    expect(masked).to.have.lengthOf('a 50\\% b % c\nd'.length)
    expect(masked).to.include('50\\%')
    expect(masked).not.to.include('% c')
  })

  it('finds preamble, body and headings, ignoring commented headings', function () {
    const ids = listAnchors(DOC).map(a => a.id)
    expect(ids).to.include.members(['file', 'preamble', 'body', 'sec:1', 'sec:2', 'sec:3'])
    expect(ids).not.to.include('sec:4')
    expect(text('preamble')).to.match(/^\\documentclass/)
    expect(resolveAnchor(DOC, 'sec:1')?.title).to.equal('Intro')
  })

  it('ends a section at the next heading of the same or higher level', function () {
    expect(text('sec:1')).to.include('\\subsection{Details}')
    expect(text('sec:1')).not.to.include('\\section{End}')
    expect(text('sec:2')).to.equal('\\subsection{Details}\nDetail text.\n')
  })

  it('splits paragraphs at blank lines, headings and environments', function () {
    expect(text('par:1')).to.equal('First paragraph line one.\nLine two.')
    expect(text('par:2')).to.equal('Second paragraph 50\\% done.')
    expect(text('par:3')).to.equal('After figure.')
    expect(text('par:4')).to.equal('Detail text.')
    expect(text('par:5')).to.equal('Last.')
  })

  it('numbers environments per name with line ranges', function () {
    const fig = resolveAnchor(DOC, 'env:figure:1')
    expect(fig?.fromLine).to.equal(9)
    expect(fig?.toLine).to.equal(11)
  })

  it('recomputes ranges after an edit shifts lines', function () {
    const edited = DOC.replace('Line two.', 'Line two.\nLine three.')
    expect(resolveAnchor(edited, 'par:5')?.fromLine).to.equal(
      (resolveAnchor(DOC, 'par:5')?.fromLine ?? 0) + 1
    )
  })

  it('uses \\frametitle as the title of beamer frames', function () {
    const beamer = '\\begin{document}\n\\begin{frame}\n\\frametitle{Datasets}\nx\n\\end{frame}\n\\end{document}'
    expect(resolveAnchor(beamer, 'env:frame:1')?.title).to.equal('Datasets')
  })

  it('does not count lone command lines as paragraphs', function () {
    const doc = '\\begin{document}\n\\maketitle\n\nText.\n\\newpage\n\\bibliography{refs}\n\\end{document}'
    const pars = listAnchors(doc).filter(a => a.kind === 'paragraph')
    expect(pars.map(a => doc.slice(a.from, a.to))).to.deep.equal(['Text.'])
  })

  it('treats a file without \\begin{document} as all body', function () {
    const ids = listAnchors('Para one.\n\nPara two.').map(a => a.id)
    expect(ids).to.deep.equal(['file', 'par:1', 'par:2'])
  })
})
