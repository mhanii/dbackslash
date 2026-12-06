// @ts-check
import { expect } from 'chai'
import {
  createBibliography,
  insertBibEntry,
  insertClassOption,
  optionClashFix,
  insertPackage,
  missingPackages,
  packageAvailable,
  strayPackageLines,
  updateReferences,
} from '../../../app/js/planner/latexOps.js'

const apply = (content, e) => (e ? content.slice(0, e.pos) + e.newText + content.slice(e.pos + e.oldText.length) : content)
const DOC = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage[hidelinks]{hyperref}\n\\begin{document}\nHi.\n\\end{document}'

describe('planner/latexOps', function () {
  it('inserts a package before hyperref, cleveref after it', function () {
    const e = insertPackage(DOC, 'booktabs')
    expect(e?.oldText).to.not.equal('')
    expect(apply(DOC, e)).to.include('\\usepackage{amsmath}\n\\usepackage{booktabs}\n\\usepackage[hidelinks]{hyperref}')
    expect(apply(DOC, insertPackage(DOC, 'cleveref'))).to.include('{hyperref}\n\\usepackage{cleveref}\n\\begin{document}')
    // hyperref added to a document that already loads cleveref goes before it
    const withCref = '\\documentclass{article}\n\\usepackage{amsmath}\n\\usepackage{cleveref}\n\\begin{document}\nx\n\\end{document}'
    expect(apply(withCref, insertPackage(withCref, 'hyperref'))).to.include('\\usepackage{hyperref}\n\\usepackage{cleveref}')
    // a package sharing a line with \documentclass: insert before the package, never before the class
    const oneLine = '\\documentclass{article}\\usepackage{cleveref}\n\\begin{document}\nx\n\\end{document}'
    expect(apply(oneLine, insertPackage(oneLine, 'hyperref'))).to.match(/^\\documentclass\{article\}\\usepackage\{hyperref\}\n\\usepackage\{cleveref\}/)
    // a comment inside the \\usepackage command: the replaced text is the source, not the masked copy
    const commented = '\\documentclass{article}\n\\usepackage% links\n{cleveref}\n\\begin{document}\nx\n\\end{document}'
    const ce = insertPackage(commented, 'hyperref')
    expect(ce && commented.slice(ce.pos, ce.pos + ce.oldText.length)).to.equal(ce?.oldText)
    expect(apply(commented, ce)).to.include('\\usepackage{hyperref}\n\\usepackage% links\n{cleveref}')
    const oneLineH = '\\documentclass{article}\\usepackage{hyperref}\n\\begin{document}\nx\n\\end{document}'
    expect(apply(oneLineH, insertPackage(oneLineH, 'booktabs'))).to.match(/^\\documentclass\{article\}\\usepackage\{booktabs\}\n\\usepackage\{hyperref\}/)
    expect(insertPackage(DOC, 'amsmath')).to.equal(null)
  })

  it('adds a missing option in place, or passes it when the package comes from elsewhere', function () {
    const x = DOC.replace('{amsmath}', '[dvipsnames]{xcolor}')
    expect(apply(x, insertPackage(x, 'xcolor', 'table'))).to.include('\\usepackage[dvipsnames,table]{xcolor}')
    const t = DOC.replace('{amsmath}', '{tikz}')
    expect(packageAvailable(t, 'xcolor')).to.equal(true)
    expect(apply(t, insertPackage(t, 'xcolor', 'table'))).to.match(/^\\PassOptionsToPackage\{table\}\{xcolor\}\n\\documentclass/)
    const b = '\\documentclass{beamer}\n\\begin{document}\n\\end{document}'
    expect(insertPackage(b, 'hyperref')).to.equal(null)
  })

  it('inserts after a multi-line \\usepackage, not inside it', function () {
    const m = '\\documentclass{article}\n\\usepackage[\n  margin=1in\n]{geometry}\n\\begin{document}\n\\end{document}'
    expect(apply(m, insertPackage(m, 'booktabs'))).to.include(']{geometry}\n\\usepackage{booktabs}\n\\begin{document}')
  })

  it('finds packages new text needs, respecting providers', function () {
    const text = '\\toprule a \\\\ \\rowcolor{blue} \\url{x} \\begin{align} \\end{align} \\pageref{LastPage}'
    const need = missingPackages(text, DOC).map(p => `${p.name}${p.options ? `[${p.options}]` : ''}`)
    expect(need).to.deep.equal(['booktabs', 'xcolor[table]', 'lastpage']) // url via hyperref, amsmath loaded
    expect(missingPackages('% \\toprule in a comment', DOC)).to.deep.equal([])
    expect(missingPackages('\\begin{itemize}[noitemsep]', DOC).map(p => p.name)).to.deep.equal(['enumitem'])
  })

  it('finds \\usepackage lines in the body', function () {
    const d = DOC.replace('Hi.', 'Hi.\n\\usepackage[table]{xcolor}')
    const s = strayPackageLines(d)
    expect(s).to.have.lengthOf(1)
    expect(s[0].packages).to.deep.equal([{ name: 'xcolor', options: 'table' }])
    expect(apply(d, { pos: s[0].pos, oldText: s[0].text, newText: '' })).to.equal(DOC)
  })

  it('adds bibliography entries and updates references', function () {
    const bib = '\\begin{thebibliography}{9}\n\\bibitem{a} A.\n\\end{thebibliography}'
    expect(apply(bib, insertBibEntry(bib, 'main.tex', '\\bibitem{b} B.'))).to.include('\\bibitem{b} B.\n\\end{thebibliography}')
    const main = '\\input{intro}\n\\include{intro.tex}\n\\includegraphics[width=2cm]{figs/a.png}'
    let out = main
    for (const e of updateReferences(main, 'intro.tex', 'introduction.tex')) out = apply(out, e)
    expect(out).to.equal('\\input{introduction}\n\\include{introduction.tex}\n\\includegraphics[width=2cm]{figs/a.png}')
  })

  it('creates a bibliography of the entry kind', function () {
    const doc = '\\documentclass{article}\n\\begin{document}\nHi.\n\\end{document}'
    const item = createBibliography(doc, '\\bibitem{a} A.')
    expect(item?.file).to.equal(null)
    expect(apply(doc, item?.edits[0])).to.include(
      'Hi.\n\\begin{thebibliography}{99}\n\\bibitem{a} A.\n\\end{thebibliography}\n\\end{document}'
    )
    const bib = createBibliography(doc, '@book{a, title={A}}')
    expect(bib?.file).to.deep.equal({ path: 'references.bib', content: '@book{a, title={A}}\n' })
    expect(apply(doc, bib?.edits[0])).to.include('\\bibliography{references}\n\\end{document}')
    expect(apply(doc, bib?.edits[0])).to.include('\\bibliographystyle{plain}')
    // the plan's style ("APA format only", 37BB0E97); anything that is not a style name falls back to plain
    expect(apply(doc, createBibliography(doc, '@book{a, title={A}}', { style: 'apalike' })?.edits[0])).to.include('\\bibliographystyle{apalike}\n')
    expect(apply(doc, createBibliography(doc, '@book{a, title={A}}', { style: 'x}{y' })?.edits[0])).to.include('\\bibliographystyle{plain}')
    const bl = doc.replace('\\begin{document}', '\\usepackage{biblatex}\n\\begin{document}')
    let out = bl
    for (const e of createBibliography(bl, '@book{a, title={A}}')?.edits ?? []) out = apply(out, e)
    expect(out).to.include('\\addbibresource{references.bib}\n\\begin{document}')
    expect(out).to.include('\\printbibliography\n\\end{document}')
    // a body printing with \printbibliography is biblatex even when nothing loads it (40F05998)
    const pb = doc.replace('Hi.', 'Hi.\n\\printbibliography[type=article]')
    let out2 = pb
    for (const e of createBibliography(pb, '@book{a, title={A}}')?.edits ?? []) out2 = apply(out2, e)
    expect(out2).to.include('\\usepackage{biblatex}\n\\addbibresource{references.bib}\n\\begin{document}').and.not.include('\\bibliographystyle')
    expect(out2.match(/\\printbibliography/g)).to.have.lengthOf(1)
  })
  it('creates the .bib file the document already names, without new commands', function () {
    const doc = '\\documentclass{article}\n\\begin{document}\n\\bibliographystyle{custom}\n\\bibliography{refs}\n\\end{document}'
    expect(createBibliography(doc, '@book{a, title={A}}')).to.deep.equal({ file: { path: 'refs.bib', content: '@book{a, title={A}}\n' }, edits: [] })
  })

  it('writes the first entry into an empty or blank .bib', function () {
    expect(apply('\n', insertBibEntry('\n', 'refs.bib', '@book{a, title={A}}'))).to.equal('@book{a, title={A}}\n')
    expect(insertBibEntry('', 'refs.bib', '@book{a, title={A}}')).to.deep.equal({ pos: 0, oldText: '', newText: '@book{a, title={A}}\n' })
  })

  it('adds a class option to \\documentclass, keeping the others', function () {
    const doc = '\\documentclass[12pt]{report}\n\\begin{document}\n\\end{document}'
    expect(apply(doc, insertClassOption(doc, 'twoside'))).to.match(/^\\documentclass\[12pt,twoside\]\{report\}/)
    expect(apply('\\documentclass{article}', insertClassOption('\\documentclass{article}', 'twoside'))).to.equal('\\documentclass[twoside]{article}')
    expect(insertClassOption('\\documentclass[twoside]{book}', 'twoside')).to.equal(null)
  })

  it('fixes an option clash by passing the options before \\documentclass', function () {
    const doc = '\\documentclass{article}\n\\usepackage{tikz}\n\\usepackage[table]{xcolor}\n\\begin{document}\n\\end{document}'
    const fixed = apply(doc, optionClashFix(doc, 'xcolor'))
    expect(fixed.startsWith('\\PassOptionsToPackage{table}{xcolor}\n\\documentclass')).to.equal(true)
    expect(optionClashFix(fixed, 'xcolor')).to.equal(null)
    expect(optionClashFix(doc, 'tikz')).to.equal(null)
  })
})
