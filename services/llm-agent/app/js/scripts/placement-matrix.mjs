// Checks latex/placement.js against pdflatex: compiles every construct in
// every container, and every boundary case of the rules, then compares what
// pdflatex says (an error or not) with what placementViolations predicts.
// Exits 1 on any disagreement.
//
//   node app/js/scripts/placement-matrix.mjs [--docker develop-clsi-1]
//
// Without --docker, pdflatex must be on PATH (TeX Live with longtable,
// caption, subcaption, multicol, tikz, listings, wrapfig, algorithmicx,
// mwe). With it, the files are compiled in that container (CLSI has TeX).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { placementViolations } from '../latex/placement.js'

const CONTAINERS = {
  body: ['', ''],
  'figure-float': ['\\begin{figure}[h]\\centering ', '\\end{figure}'],
  'table-float': ['\\begin{table}[h]\\centering ', '\\end{table}'],
  'tabular-cell': ['\\begin{tabular}{|p{5cm}|}\\hline ', '\\\\\\hline\\end{tabular}'],
  'longtable-cell': ['\\begin{longtable}{|p{5cm}|}\\hline ', '\\\\\\hline\\end{longtable}'],
  'minipage-in-longtable': ['\\begin{longtable}{|p{5cm}|}\\hline\\begin{minipage}{4cm} ', '\\end{minipage}\\\\\\hline\\end{longtable}'],
  minipage: ['\\begin{minipage}{6cm} ', '\\end{minipage}'],
  multicols: ['\\begin{multicols}{2} ', '\\end{multicols}'],
  footnote: ['Text\\footnote{', '}'],
  'list-item': ['\\begin{itemize}\\item ', '\\end{itemize}'],
  parbox: ['\\parbox{5cm}{', '}'],
}
const CONSTRUCTS = {
  caption: '\\includegraphics[width=2cm]{example-image}\\caption{A}',
  captionof: '\\includegraphics[width=2cm]{example-image}\\captionof{figure}{A}',
  captionsetup: '\\captionsetup{type=figure}A',
  subcaptionbox: '\\subcaptionbox{A}{\\includegraphics[width=2cm]{example-image}}',
  subfigure: '\\begin{subfigure}{2cm}\\includegraphics[width=2cm]{example-image}\\caption{A}\\end{subfigure}',
  'figure-env': '\\begin{figure}[h]\\includegraphics[width=2cm]{example-image}\\caption{A}\\end{figure}',
  'table-env': '\\begin{table}[h]\\caption{T}\\begin{tabular}{c}x\\end{tabular}\\end{table}',
  algorithm: '\\begin{algorithm}\\caption{A}\\begin{algorithmic}\\State x\\end{algorithmic}\\end{algorithm}',
  longtable: '\\begin{longtable}{c}x\\\\\\end{longtable}',
  itemize: '\\begin{itemize}\\item a\\item b\\end{itemize}',
  verb: '\\verb|a_b|',
  verbatim: '\\begin{verbatim}\na_b\n\\end{verbatim}\n',
  lstlisting: '\\begin{lstlisting}\na_b\n\\end{lstlisting}\n',
  'display-math': '\\[ x^2 \\]',
}
const T = (cols, body) => `\\begin{tabular}{${cols}}${body}\\end{tabular}`
// the boundaries of each rule: what compiles next to what does not
const CASES = {
  'sub-captionsetup': '\\begin{center}\\captionsetup{type=figure}\\subcaptionbox{A}{\\includegraphics[width=2cm]{example-image}}\\caption{F}\\end{center}',
  'caption-captype': '\\begin{minipage}{4cm}\\makeatletter\\def\\@captype{figure}\\makeatother\\caption{A}\\end{minipage}',
  'longtable-head-caption': '\\begin{longtable}{|p{5cm}|}\\caption{T}\\\\\\hline x\\\\\\hline\\end{longtable}',
  'longtable-rebind-captionof': '\\let\\origcaption\\caption\\begin{longtable}{p{5cm}}x \\begin{minipage}{4cm}\\let\\caption\\origcaption\\captionof{figure}{A}\\end{minipage}\\\\\\end{longtable}',
  'longtable-cell-text-caption': '\\begin{longtable}{p{5cm}}x \\refstepcounter{figure}\\label{f}\\textbf{Figure~\\thefigure: A}\\\\\\end{longtable}',
  'figure-H-in-minipage': '\\begin{minipage}{6cm}\\begin{figure}[H]x\\end{figure}\\end{minipage}',
  'longtable-twocolumn-switch': '\\twocolumn x\\onecolumn\\begin{longtable}{c}x\\\\\\end{longtable}',
  'longtable-twocolumn': '\\twocolumn x\\begin{longtable}{c}x\\\\\\end{longtable}',
  'verb-in-texttt-alternative': 'x\\footnote{\\texttt{a\\_b}}',
  'threeparttable-caption': '\\begin{threeparttable}\\caption{T}\\begin{tabular}{c}x\\end{tabular}\\end{threeparttable}',
  'align-last-cell': T('p{2cm}p{2cm}', 'a & \\centering b \\\\ \\hline c & d \\\\ '),
  'align-first-cell': T('p{2cm}p{2cm}', '\\centering a & b \\\\ \\hline c & d \\\\ '),
  'align-tabularnewline': T('p{2cm}p{2cm}', 'a & \\centering b \\tabularnewline \\hline c & d \\\\ '),
  'align-arraybackslash': T('p{2cm}p{2cm}', 'a & \\centering\\arraybackslash b \\\\ \\hline c & d \\\\ '),
  'align-group': T('p{2cm}p{2cm}', 'a & {\\centering b} \\\\ \\hline c & d \\\\ '),
  'align-minipage': T('p{2cm}p{2cm}', 'a & \\begin{minipage}{1cm}\\centering b\\end{minipage} \\\\ \\hline c & d \\\\ '),
  'align-before-end': T('p{2cm}p{2cm}', 'a & b \\\\ c & \\centering d \\\\ '),
  'align-spec-last': T('p{2cm}>{\\centering}p{2cm}', 'a & b \\\\ \\hline c & d \\\\ '),
  'align-spec-last-arraybackslash': T('p{2cm}>{\\centering\\arraybackslash}p{2cm}', 'a & b \\\\ \\hline c & d \\\\ '),
  'align-spec-first': T('>{\\centering}p{2cm}p{2cm}', 'a & b \\\\ \\hline c & d \\\\ '),
  'align-spec-star': T('*{2}{>{\\raggedright}p{2cm}}', 'a & b \\\\ \\hline c & d \\\\ '),
  'align-longtable': '\\begin{longtable}{p{2cm}p{2cm}}a & \\raggedright b \\\\ \\hline c & d \\\\ \\end{longtable}',
}
const PRE =
  '\\documentclass{article}\n\\usepackage{graphicx,longtable,array,caption,subcaption,multicol,tikz,listings,amsmath,wrapfig,algorithm,algpseudocode,float,threeparttable}\n\\begin{document}\n'

const docs = {}
for (const [c, [open, close]] of Object.entries(CONTAINERS)) for (const [k, v] of Object.entries(CONSTRUCTS)) docs[`${c}__${k}`] = PRE + open + v + close + '\n\\end{document}\n'
for (const [k, v] of Object.entries(CASES)) docs[k] = PRE + v + '\n\\end{document}\n'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-'))
for (const [k, v] of Object.entries(docs)) fs.writeFileSync(path.join(dir, `${k}.tex`), v)
const docker = process.argv.includes('--docker') ? process.argv[process.argv.indexOf('--docker') + 1] : null
const script = 'for f in *.tex; do b=${f%.tex}; timeout 60 pdflatex -interaction=nonstopmode -halt-on-error $f >/dev/null 2>&1; if grep -q "^!" $b.log; then echo "$b FAIL"; else echo "$b ok"; fi; done'
let out
if (docker) {
  const remote = `/tmp/${path.basename(dir)}`
  execFileSync('docker', ['cp', dir, `${docker}:${remote}`])
  out = execFileSync('docker', ['exec', docker, 'sh', '-c', `cd ${remote} && ${script}; rm -rf ${remote}`], { encoding: 'utf8' })
} else {
  out = execFileSync('sh', ['-c', `cd ${dir} && ${script}`], { encoding: 'utf8' })
}
fs.rmSync(dir, { recursive: true, force: true })

let bad = 0
for (const line of out.trim().split('\n')) {
  const [k, r] = line.split(' ')
  const v = placementViolations(docs[k])
  if ((r === 'FAIL') !== v.length > 0) {
    bad++
    console.log(`DISAGREE ${k}: pdflatex ${r}, predicted ${v.length ? v[0].message : 'ok'}`)
  }
}
console.log(`${Object.keys(docs).length} cases, ${bad} disagreements`)
process.exit(bad ? 1 : 0)
