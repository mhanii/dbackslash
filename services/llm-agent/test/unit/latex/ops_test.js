// @ts-check
import { expect } from 'chai'
import { addClassOption, addEntry, addPackage, addPageDefaults, addSetup, addTikzLibrary, entryKind, graphicsFolders, hasEntry, hasPackage, lacksLabel, letBreak, loadedBibFiles, missingClassOptions, missingPackages, missingSetup, missingTikzLibraries, renameReferences, takePackages, takesItem, wideBox } from '../../../app/js/latex/ops.js'

const ROOT = '\\documentclass{article}\n'

describe('latex/ops', function () {
  it('addPageDefaults sets the page of a document that says nothing about it', function () {
    const doc = (preamble, body = '', cls = 'article') => `\\documentclass{${cls}}\n${preamble}\\begin{document}\n${body}\\end{document}`
    const geometry = '\\usepackage[margin=1in]{geometry}\n'
    const caption = '\\usepackage[tableposition=top]{caption}\n'
    const table = (a, b) => `\\begin{table}\n${a}\n${b}\n\\end{table}\n`
    const [above, below] = [table('\\caption{C}', '\\begin{tabular}{l}a\\end{tabular}'), table('\\begin{tabular}{l}a\\end{tabular}', '\\caption{C}')]
    const set = (root, text = root) => addPageDefaults(root, text)
    expect(set(doc(''))).to.equal(doc(geometry))
    expect(set(doc('', above))).to.equal(doc(geometry + caption, above))
    // the caption of one table is not above the next one
    expect(set(doc('', below + below))).to.equal(doc(geometry, below + below))
    expect(set(set(doc('', above)))).to.equal(set(doc('', above)))
    for (const own of ['\\usepackage[margin=2cm]{geometry}\n', '\\usepackage{fullpage}\n', '\\setlength{\\textwidth}{12cm}\n', '\\addtolength\\oddsidemargin{-1cm}\n']) expect(set(doc(own)), own).to.equal(doc(own))
    for (const own of ['\\usepackage{subcaption}\n', '\\setlength{\\belowcaptionskip}{4pt}\n']) expect(set(doc(geometry + own, above)), own).to.equal(doc(geometry + own, above))
    expect(set(doc('', above, 'beamer'))).to.equal(doc('', above, 'beamer'))
  })

  describe('addPackage', function () {
    it('adds a line after the class or the last package, whatever follows it', function () {
      const one = addPackage(ROOT, 'booktabs')
      expect(one).to.equal('\\documentclass{article}\n\\usepackage{booktabs}\n')
      expect(addPackage(one, 'xcolor', 'table')).to.equal('\\documentclass{article}\n\\usepackage{booktabs}\n\\usepackage[table]{xcolor}\n')
      expect(addPackage('\\documentclass{article}\\begin{document}x', 'tikz')).to.equal('\\documentclass{article}\n\\usepackage{tikz}\n\\begin{document}x')
      expect(addPackage('\\documentclass{article} % class', 'tikz')).to.equal('\\documentclass{article} % class\n\\usepackage{tikz}\n')
    })

    it('changes nothing when the package is there, also through another one', function () {
      const root = addPackage(ROOT, 'pgfplots')
      expect(hasPackage(root, 'tikz')).to.equal(true)
      expect(addPackage(root, 'graphicx')).to.equal(root)
    })

    it('gives a loaded package its missing options', function () {
      expect(addPackage(`${ROOT}\\usepackage[dvipsnames]{xcolor}\n`, 'xcolor', 'table')).to.include('\\usepackage[dvipsnames,table]{xcolor}')
      // loaded by tikz: the option has to come before that
      const root = addPackage(`${ROOT}\\usepackage{tikz}\n`, 'xcolor', 'table')
      expect(root).to.match(/^\\PassOptionsToPackage\{table\}\{xcolor\}\n\\documentclass/)
      expect(hasPackage(root, 'xcolor', 'table')).to.equal(true)
    })

    it('keeps hyperref last, except for cleveref', function () {
      const root = ['hyperref', 'amsmath', 'cleveref', 'array'].reduce((r, p) => addPackage(r, p), ROOT)
      expect(root.match(/\{(\w+)\}/g)).to.deep.equal(['{article}', '{amsmath}', '{array}', '{hyperref}', '{cleveref}'])
      expect(addPackage(`${ROOT}\\usepackage{cleveref}\n`, 'hyperref')).to.include('\\usepackage{hyperref}\n\\usepackage{cleveref}')
    })

    it('does not count a commented package', function () {
      expect(hasPackage(`${ROOT}% \\usepackage{tikz}\n`, 'tikz')).to.equal(false)
    })
  })

  it('addClassOption adds an option once', function () {
    const root = addClassOption(ROOT, 'twoside')
    expect(root).to.equal('\\documentclass[twoside]{article}\n')
    expect(addClassOption(root, 'twoside')).to.equal(root)
    expect(addClassOption(root, '11pt')).to.equal('\\documentclass[twoside,11pt]{article}\n')
  })

  it('knows what other packages and classes load, also with an option', function () {
    const preamble = (load, cls = 'article') => `\\documentclass{${cls}}\n${load}\n\\begin{document}`
    const tikz = '\\begin{tikzpicture}\\end{tikzpicture}'
    expect(missingPackages(tikz, preamble('\\usepackage[most]{tcolorbox}'))).to.deep.equal([])
    expect(missingPackages(tikz, preamble('\\usepackage{tcolorbox}'))).to.deep.equal([['tikz', '']])
    expect(missingPackages('\\toprule', preamble('', 'acmart'))).to.deep.equal([])
    // todonotes loads xcolor: loaded again with an option, it is an option clash
    expect(addPackage(preamble('\\usepackage{todonotes}'), 'xcolor', 'table')).to.match(/^\\PassOptionsToPackage\{table\}\{xcolor\}\n/)
    expect(missingPackages('\\begin{tabular}{>{\\bfseries}l}', preamble('\\usepackage{longtable}'))).to.deep.equal([['array', '']])
    for (const spec of ['{lm{3cm}}', '{m{\\linewidth}}', '[t]{l\n  >{\\bfseries}r}', '{*{2}{>{\\itshape}l}}', '{p{\\dimexpr.5\\linewidth}b{1cm}}', '{@{\\makebox[1cm]{\\textbf{x}}}m{3cm}}']) expect(missingPackages(`\\begin{tabular}${spec}`, preamble('')), spec).to.deep.equal([['array', '']])
    for (const spec of ['{l}', '{p{3cm}}m{x}', '{@{}lr@{}} a >{b}', '{*{3}{c}} 5 >{}']) expect(missingPackages(`\\begin{tabular}${spec}`, preamble('')), spec).to.deep.equal([])
    expect(missingPackages('\\begin{tabular*}{\\linewidth}{lm{1cm}}', preamble(''))).to.deep.equal([['array', '']])
    expect(missingPackages(tikz, preamble('\\PassOptionsToPackage{most}{tcolorbox}\n\\usepackage{tcolorbox}'))).to.deep.equal([])
  })

  it('knows which .bib files are printed, and when a \\bibitem needs a label', function () {
    const files = load => ['main.tex', 'refs.bib', 'old.bib'].map(path => ({ path, text: path === 'main.tex' ? load : '' }))
    const loaded = load => loadedBibFiles(files(load)).map(f => f.path)
    expect(loaded('\\bibliography{refs}')).to.deep.equal(['refs.bib'])
    expect(loaded('\\addbibresource{refs.bib}\\addbibresource{old.bib}')).to.deep.equal(['refs.bib', 'old.bib'])
    expect(loaded('% \\bibliography{refs}')).to.deep.equal([])
    expect(loaded('\\bibliography{./refs}\\lstinputlisting{old.bib}')).to.deep.equal(['refs.bib'])
    // a name that cannot be followed: any of them may be it
    expect(loaded('\\bibliography{\\mybib}')).to.deep.equal(['refs.bib', 'old.bib'])
    const natbib = options => `\\documentclass{article}\n\\usepackage${options}{natbib}\n`
    expect(lacksLabel(natbib('[round]'), '\\bibitem{a} A.')).to.equal(true)
    expect(lacksLabel(natbib(''), 'A.')).to.equal(true)
    expect(lacksLabel(natbib(''), '\\bibitem[Smith(2020)]{a} A.')).to.equal(false)
    expect(lacksLabel(natbib('[numbers]'), '\\bibitem{a} A.')).to.equal(false)
    expect(lacksLabel(`${natbib('')}\\setcitestyle{square,numbers}`, '\\bibitem{a} A.')).to.equal(false)
    expect(lacksLabel(natbib(''), '@book{a,}')).to.equal(false)
    expect(lacksLabel('\\documentclass{article}', '\\bibitem{a} A.')).to.equal(false)
  })

  it('missingPackages names what the text uses and the root does not load', function () {
    expect(missingPackages('\\toprule \\rowcolor{red} % \\includegraphics{x}', ROOT)).to.deep.equal([['booktabs', ''], ['xcolor', 'table']])
    expect(missingPackages('\\begin{figure}[H]', ROOT)).to.deep.equal([['float', '']])
    expect(missingPackages('\\begin{table}[htbp]', ROOT)).to.deep.equal([])
    expect(missingPackages('\\toprule', addPackage(ROOT, 'booktabs'))).to.deep.equal([])
    expect(missingPackages('\\url{x}', addPackage(ROOT, 'hyperref'))).to.deep.equal([])
    // \citet is natbib's, unless biblatex is loaded, which clashes with natbib
    expect(missingPackages('\\citet{k}', ROOT)).to.deep.equal([['natbib', '']])
    expect(missingPackages('\\citet{k}', addPackage(ROOT, 'biblatex'))).to.deep.equal([])
  })

  it('lets LaTeX break a word of the text, not of a name', function () {
    const free = word => `\\hspace{0pt}${word}`
    expect(letBreak('a & \\textbf{Experiment ID} & Experiments', 'Experiment')).to.equal(`a & \\textbf{${free('Experiment')} ID} & Experiments`)
    expect(letBreak('\\cellcolor{critical}\\label{tab:critical} critical % critical', 'critical')).to.equal(`\\cellcolor{critical}\\label{tab:critical} ${free('critical')} % critical`)
    for (const none of [free('critical'), '\\href{https://critical.org}{x}', '\\includegraphics[width=1cm]{critical}', '\\nolinkurl{critical}', '\\path{critical}', '\\verb|critical|', '\\critical', 'uncritical', 'non-critical']) expect(letBreak(none, 'critical'), none).to.equal(null)
  })

  it('loads nothing for a command the document defines itself', function () {
    const names = (text, root = ROOT) => missingPackages(text, root).map(([name]) => name)
    for (const own of ['\\newcommand{\\unit}[1]{#1}', '\\newcommand\\unit{m}', '\\providecommand*{\\unit}{m}', '\\def\\unit#1{#1}', '\\let\\unit\\textit', '\\NewDocumentCommand{\\unit}{m}{#1}']) {
      expect(names(`${own}\n\\unit{m}`), own).to.deep.equal([])
      expect(names('\\unit{m}', `${ROOT}\n${own}`), own).to.deep.equal([])
      expect(names(`${own}\n\\unit{m} \\num{3}`), own).to.deep.equal(['siunitx'])
    }
    // LaTeX says it is undefined: the definition is in a group, or comes later
    expect(missingPackages('\\unit{m}', `${ROOT}\n{\\def\\unit{m}}`, '')).to.deep.equal([['siunitx', '']])
    expect(names('\\newenvironment{tblr}[1]{}{}\n\\begin{tblr}{x}')).to.deep.equal([])
    expect(names('% \\newcommand{\\unit}{m}\n\\unit{m}')).to.deep.equal(['siunitx'])
    expect(names('\\renewcommand{\\unit}{m}\n\\unit{m}')).to.deep.equal(['siunitx'])
    expect(names('\\hyperref[a]{b} $\\square$ \\columncolor{red}')).to.have.members(['hyperref', 'amssymb', 'xcolor'])
  })

  it('leaves the code of a listing alone', function () {
    const listing = '\\begin{verbatim}\n\\usepackage{tikz}\n\\toprule\n\\end{verbatim}\n'
    expect(takePackages(`${listing}\\usepackage{a}\n`)).to.deep.equal({ text: listing, packages: [['a', '']] })
    expect(missingPackages(listing, ROOT)).to.deep.equal([])
    expect(missingPackages('\\begin{lstlisting}[language=TeX]\n\\toprule\n\\end{lstlisting} \\midrule', ROOT).map(([name]) => name)).to.have.members(['listings', 'booktabs'])
  })

  it('takePackages moves \\usepackage lines out of a text', function () {
    expect(takePackages('a\n\\usepackage[table]{xcolor}\n\\usepackage{a, b}\nc')).to.deep.equal({ text: 'a\nc', packages: [['xcolor', 'table'], ['a', ''], ['b', '']] })
  })

  it('adds entries to the bibliography of their kind', function () {
    const item = '\\bibitem{a} A.'
    const bib = '@book{b,\n title={B}}'
    const text = '\\begin{thebibliography}{9}\n\\end{thebibliography}'
    expect([item, bib].map(entryKind)).to.deep.equal(['bibitem', 'bibtex'])
    expect(takesItem(text)).to.equal(true)
    expect(takesItem('% \\end{thebibliography}')).to.equal(false)
    expect(addEntry(text, 'a', item)).to.equal('\\begin{thebibliography}{9}\n\\bibitem{a} A.\n\\end{thebibliography}')
    expect(addEntry(text, 'a', 'A.')).to.equal(addEntry(text, 'a', item))
    expect(addEntry('', 'b', bib)).to.equal(`${bib}\n`)
    expect(hasEntry(addEntry('@misc{x,}', 'b', bib), 'b')).to.equal(true)
    expect(hasEntry(text, 'a')).to.equal(false)
  })

  it('renameReferences follows a renamed file, keeping the way it was written', function () {
    expect(renameReferences('\\input{ch/a} \\input{ch/a.tex} \\input{ch/ab} \\bibliography{x,ch/a}', 'ch/a.tex', 'ch/b.tex')).to.equal('\\input{ch/b} \\input{ch/b.tex} \\input{ch/ab} \\bibliography{x,ch/a}')
    const all = [
      ['\\includeonly{ch/a,ch/c}', 'ch/a.tex', 'ch/b.tex', '\\includeonly{ch/b,ch/c}'],
      ['\\input ch/a\n', 'ch/a.tex', 'ch/b.tex', '\\input ch/b\n'],
      ['\\import{./ch/}{a}', 'ch/a.tex', 'new/b.tex', '\\import{new/}{b}'],
      ['\\bibliography{x,ch/a}', 'ch/a.bib', 'b.bib', '\\bibliography{x,b}'],
      ['\\usepackage[x]{mine}\\input{mine}', 'mine.sty', 'ours.sty', '\\usepackage[x]{ours}\\input{mine}'],
      ['\\documentclass[a4paper]{mine}', 'mine.cls', 'ours.cls', '\\documentclass[a4paper]{ours}'],
      ['\\import{ch/}{a}', 'ch/a.pdf', 'ch/b.pdf', '\\import{ch/}{a}'],
      ['\\import{ch/}{a.tex}', 'a.tex', 'b.tex', '\\import{ch/}{a.tex}'],
      // another file with the same name, and text that only shows the name
      ['\\input{plot}\\includegraphics{plot}', 'plot.pdf', 'fig.pdf', '\\input{plot}\\includegraphics{fig}'],
      ['\\texttt{a.py} \\myfile{a.py} \\addplot table[x=t] {a.py};', 'a.py', 'b.py', '\\texttt{a.py} \\myfile{b.py} \\addplot table[x=t] {b.py};'],
      ['\\label{ch/a}\\ref{ch/a}', 'ch/a.tex', 'ch/b.tex', '\\label{ch/a}\\ref{ch/a}'],
    ]
    for (const [text, from, to, expected] of all) expect(renameReferences(text, from, to)).to.equal(expected)
    const folders = graphicsFolders('\\graphicspath{{./img/}{old/}} % \\graphicspath{{no/}}')
    expect(folders).to.deep.equal(['img/', 'old/'])
    expect(renameReferences('\\includegraphics{logo}', 'img/logo.png', 'img/mark.png', { folders })).to.equal('\\includegraphics{mark}')
    expect(renameReferences('\\includegraphics{logo.png}', 'img/logo.png', 'figs/logo.png', { folders })).to.equal('\\includegraphics{figs/logo.png}')
    // two files with one name: the one in the main folder is found first
    const two = { folders, files: ['logo.png', 'img/logo.png'] }
    for (const name of ['logo', 'logo.png']) expect(renameReferences(`\\includegraphics{${name}}`, 'img/logo.png', 'img/mark.png', two)).to.equal(`\\includegraphics{${name}}`)
    expect(renameReferences('\\includegraphics{logo}', 'logo.png', 'mark.png', two)).to.equal('\\includegraphics{mark}')
    expect(renameReferences('\\includegraphics{logo}', 'img/logo.png', 'img/mark.png', { folders, files: ['mark.pdf', 'img/logo.png'] })).to.equal('\\includegraphics{img/mark}')
    expect(renameReferences('\\includegraphics[width=1cm]{old.png}', 'old.png', 'new.png')).to.equal('\\includegraphics[width=1cm]{new.png}')
  })

  it('wideBox finds the table or drawing that is too wide as a whole', function () {
    const table = '\\begin{tabular}{l}\na\n\\end{tabular}'
    expect(wideBox(`x\n${table}\ny`, 2, 5)).to.equal(table)
    expect(wideBox(`x\n${table}\ny`, 4, 5)).to.equal(table) // a drawing is reported at its end
    expect(wideBox(`x\n${table}\ny`, 3, 3)).to.equal(null) // a cell
    expect(wideBox(`${table}\n${table}`, 1, 6)).to.equal(null) // next to each other
    expect(wideBox(`\\begin{adjustbox}{max width=\\linewidth}\n${table}\n\\end{adjustbox}`, 2, 5)).to.equal(null)
    expect(wideBox(`\\resizebox{1.2\\linewidth}{!}{%\n${table}}`, 2, 5)).to.equal(null)
    // deep inside one, where LaTeX takes no other
    for (const begin of ['\\begin', '\\begin ']) expect(wideBox(`${begin}{adjustbox}{minipage=\\linewidth}\nText.\n\n${table}\n\\end{adjustbox}`, 4, 7)).to.equal(null)
    expect(wideBox(`\\begin{adjustbox}{center}\na\n\\end{adjustbox}\n\n${table}`, 5, 8)).to.equal(table)
    const nested = `\\begin{tikzpicture}\n\\node{${table}};\n\\end{tikzpicture}`
    expect(wideBox(nested, 5, 6)).to.equal(nested)
  })

  it('finds the TikZ libraries a picture needs', function () {
    const picture = '\\begin{tikzpicture}[b/.style={diamond, draw}, arrow/.style={-Latex}]\n\\node[b, right=1cm of a] {x};\n\\end{tikzpicture}'
    expect(missingTikzLibraries(picture, '')).to.deep.equal(['arrows.meta', 'positioning', 'shapes.geometric'])
    expect(missingTikzLibraries(picture, '\\usetikzlibrary{arrows.meta, positioning,shapes.geometric}')).to.deep.equal([])
    expect(missingTikzLibraries('The Latex tool, right=1 of a. \\begin{tikzpicture}\\draw[->] (0,0) -- (1,1);\\end{tikzpicture}', '')).to.deep.equal([])
    expect(addTikzLibrary('\\documentclass{article}\n\\begin{document}', 'calc')).to.equal('\\documentclass{article}\n\\usepackage{tikz}\n\\usetikzlibrary{calc}\n\\begin{document}')
  })

  it('keeps \\captionof working in the cells of a longtable', function () {
    const table = '\\begin{longtable}{p{3cm}}\n\\captionof{figure}{x}\\\\\n\\end{longtable}'
    const root = '\\documentclass{article}\n\\begin{document}\n'
    const [line] = missingSetup(table, root)
    expect(addSetup(root, line)).to.include('\\let\\caption\\floatcaption').and.include('}}\n\\begin{document}')
    expect(missingSetup(table, addSetup(root, line))).to.deep.equal([])
    // the preamble alone, as a region of its own
    expect(addSetup('\\documentclass{article}\n\n', line)).to.equal(`\\documentclass{article}\n${line}\n`)
    expect(missingSetup('\\captionof{figure}{x}\n\\begin{longtable}{l}\na\n\\end{longtable}', root)).to.deep.equal([])
    // inside a command of the document's own: only where that one is used in the table
    const defined = '\\documentclass{article}\n\\newcommand{\\panel}[2]{%\n  \\begin{minipage}{3cm}\\captionof{figure}{#1}\\end{minipage}}\n\\newcommand{\\other}{x}\n\\begin{document}\n'
    const using = command => `\\begin{longtable}{p{3cm}}\n\\${command}{a}{b} \\\\\n\\end{longtable}`
    expect(missingSetup(using('panel'), defined)).to.deep.equal([line])
    for (const start of ['\\newcommand*\\panel[2][x]', '\\NewDocumentCommand{\\panel}{O{\\textbf{Figure}} m}', '\\def\\panel#1#2', '\\def\\panel(#1),#2;']) {
      const define = body => `\\documentclass{article}\n${start}{${body}}\n\\begin{document}\n`
      expect(missingSetup(using('panel'), define('a\n% why\n\n\\captionof{figure}{#1}')), start).to.deep.equal([line])
      // the next definition is not its body
      expect(missingSetup(using('panel'), define('{a}') + '\\def\\other{\\captionof{figure}{x}}'), start).to.deep.equal([])
    }
    for (const command of ['other', 'panels']) expect(missingSetup(using(command), defined), command).to.deep.equal([])
  })

  describe('missingClassOptions', function () {
    it('wants twoside for even-page header selectors, unless the document chose oneside', function () {
      const text = '\\fancyhead[LE,RO]{\\thepage}'
      expect(missingClassOptions(text, '\\documentclass{article}')).to.deep.equal(['twoside'])
      expect(missingClassOptions(text, '\\documentclass[twoside]{article}')).to.deep.equal([])
      expect(missingClassOptions(text, '\\documentclass[oneside]{book}')).to.deep.equal([])
      expect(missingClassOptions(text, '\\PassOptionsToClass{oneside}{article}\n\\documentclass{article}')).to.deep.equal([])
      expect(missingClassOptions('\\fancyhead[L]{x}', '\\documentclass{article}')).to.deep.equal([])
    })
  })
})
