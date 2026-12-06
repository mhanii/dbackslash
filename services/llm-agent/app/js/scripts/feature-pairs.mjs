// Renders the table constructs that can paint over each other and checks the
// PDF, for the pair rules in planner/features.js (crossColored, the \multirow
// and the odd/even header hints). Each case says what must be visible; the
// `hidden` cases are the constructs the hints warn about, which must still
// fail (otherwise the hint is out of date). Exits 1 on any disagreement.
//
//   node app/js/scripts/feature-pairs.mjs [--docker develop-clsi-1]
//
// Without --docker, pdflatex and poppler must be on PATH.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { EVEN_HEAD } from '../planner/features.js'

const ROWS = '\\rowcolors{1}{yellow}{green}'
const COLS = '>{\\columncolor{blue}}p{2cm}>{\\columncolor{orange}}p{2cm}'
const shaded = (a, b) => `>{\\ifodd\\rownum\\cellcolor{${a}}\\else\\cellcolor{${b}}\\fi}p{2cm}`
const CROSS = shaded('yellow', 'green') + shaded('blue', 'orange')
const COUNT = '\\rowcolors{1}{}{}'
const MARK = '{\\color{red}\\rule{8mm}{8mm}}'
const MULTI = { top: `\\multirow{2}{*}{${MARK}}&b\\\\ &b\\\\`, bottom: `&b\\\\ \\multirow{-2}{*}{${MARK}}&b\\\\` }
const t = (before, spec, body, env = 'tabular') => `${before}\\begin{${env}}{${spec}}${body}\\end{${env}}`
const body = 'a&b\\\\ a&b\\\\ a&b\\\\ a&b\\\\'
const header = 'h&h\\\\'
const long = 'a&b\\\\\n'.repeat(120)
const oddEven = `${EVEN_HEAD}\n${t('', 'll', `FIRST&b\\\\\\endfirsthead EVEN&b\\\\\\endevenhead ODD&b\\\\\\endhead ${long}`, 'longtable')}\\clearpage `

/** colours: the colours that must all show; mark: the red square must be whole; heads: the table header on each page */
const CASES = {
  'cross-tabular': { tex: t(COUNT, CROSS, body), colours: ['yellow', 'green', 'blue', 'orange'] },
  'cross-longtable': { tex: t(COUNT, CROSS, body, 'longtable'), colours: ['yellow', 'green', 'blue', 'orange'] },
  'cross-header-cellcolor': { tex: t(COUNT, CROSS, `\\cellcolor{cyan}h&\\cellcolor{cyan}${header.slice(2)}${body}`), colours: ['cyan', 'yellow', 'green', 'blue', 'orange'] },
  'rows-header-rowcolor': { tex: t(ROWS, 'p{2cm}p{2cm}', `\\rowcolor{cyan}${header}${body}`), colours: ['cyan', 'yellow', 'green'] },
  'columns-header-rowcolor': { tex: t('', COLS, `\\rowcolor{cyan}${header}${body}`), colours: ['cyan', 'blue', 'orange'] },
  'rows-value-cellcolor': { tex: t(ROWS, 'p{2cm}p{2cm}', `a&\\cellcolor{cyan}b\\\\${body}`), colours: ['cyan', 'yellow', 'green'] },
  'columns-value-cellcolor': { tex: t('', COLS, `a&\\cellcolor{cyan}b\\\\${body}`), colours: ['cyan', 'blue', 'orange'] },
  'rows-multirow-bottom': { tex: t(ROWS, 'p{2cm}p{2cm}', MULTI.bottom), mark: true },
  'columns-multirow-bottom': { tex: t('', COLS, MULTI.bottom), mark: true },
  'cross-multirow-bottom': { tex: t(COUNT, CROSS, MULTI.bottom), mark: true },
  'header-second-box': { tex: `${oddEven}${t('', 'll', `PLAIN&b\\\\\\endhead ${long}`, 'longtable')}`, heads: ['FIRST', 'EVEN', 'ODD', 'PLAIN', 'PLAIN', 'PLAIN'] },
  'header-second-box-twice': { tex: oddEven + oddEven, heads: ['FIRST', 'EVEN', 'ODD', 'FIRST', 'ODD', 'EVEN'] },
  'rowcolors-over-columncolor': { tex: t(ROWS, COLS, body), colours: ['yellow', 'green', 'blue', 'orange'], hidden: true },
  'cross-header-rowcolor': { tex: t(COUNT, CROSS, `\\rowcolor{cyan}${header}${body}`), colours: ['cyan'], hidden: true },
  'rows-multirow-top': { tex: t(ROWS, 'p{2cm}p{2cm}', MULTI.top), mark: true, hidden: true },
  'columns-multirow-top': { tex: t('', COLS, MULTI.top), mark: true, hidden: true },
  'header-ifodd': { tex: t('', 'll', `\\ifodd\\value{page}ODD\\else EVEN\\fi&b\\\\\\endhead ${long}`, 'longtable'), heads: ['ODD', 'EVEN', 'ODD'], hidden: true },
}
const RGB = { yellow: '255,255,0', green: '0,255,0', blue: '0,0,255', orange: '255,128,0', cyan: '0,255,255', red: '255,0,0' }
const PRE = `\\documentclass{article}\n\\usepackage[rgb,table]{xcolor}\n\\usepackage{longtable,array,multirow,etoolbox}\n${Object.entries(RGB).map(([n, v]) => `\\definecolor{${n}}{RGB}{${v}}`).join('')}\n\\begin{document}\n`

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-pairs-'))
const docs = { ...CASES, 'mark-alone': { tex: t('', 'p{2cm}p{2cm}', MULTI.top) } }
for (const [k, c] of Object.entries(docs)) fs.writeFileSync(path.join(dir, `${k}.tex`), `${PRE}${c.tex}\n\\end{document}\n`)
const docker = process.argv.includes('--docker') ? process.argv[process.argv.indexOf('--docker') + 1] : null
const script = 'for f in *.tex; do b=${f%.tex}; for i in 1 2 3; do timeout 60 pdflatex -interaction=nonstopmode $f >/dev/null 2>&1; done; pdftoppm -r 72 -singlefile $b.pdf $b; pdftotext $b.pdf $b.txt; done'
if (docker) {
  const remote = execFileSync('docker', ['exec', docker, 'mktemp', '-d', '/tmp/feature-pairs-XXXXXX'], { encoding: 'utf8' }).trim()
  execFileSync('docker', ['cp', `${dir}/.`, `${docker}:${remote}`])
  execFileSync('docker', ['exec', '-w', remote, docker, 'sh', '-c', script])
  execFileSync('docker', ['cp', `${docker}:${remote}/.`, dir])
} else {
  execFileSync('sh', ['-c', script], { cwd: dir })
}

/** pixels of each colour on page 1 (binary PPM) */
function pixels(name) {
  const buf = fs.readFileSync(path.join(dir, `${name}.ppm`))
  const head = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(buf.toString('latin1', 0, 40))
  const count = {}
  for (let i = head[0].length; i < buf.length; i += 3) {
    const k = `${buf[i]},${buf[i + 1]},${buf[i + 2]}`
    count[k] = (count[k] ?? 0) + 1
  }
  return count
}
const whole = pixels('mark-alone')[RGB.red]

let bad = 0
for (const [k, c] of Object.entries(CASES)) {
  const errors = (fs.readFileSync(path.join(dir, `${k}.log`), 'latin1').match(/^!/gm) ?? []).length
  const px = pixels(k)
  const seen = fs.readFileSync(path.join(dir, `${k}.txt`), 'utf8').split('\f').slice(0, -1).map(p => /FIRST|EVEN|ODD|PLAIN/.exec(p)?.[0])
  const shows =
    (c.colours ?? []).every(n => (px[RGB[n]] ?? 0) > 100) &&
    (!c.mark || px[RGB.red] >= whole * 0.95) &&
    (!c.heads || c.heads.join() === seen.join())
  // a case that does not compile cleanly proves nothing, hidden or not
  if (errors === 0 && shows === !c.hidden) continue
  bad++
  console.log(`DISAGREE ${k}: expected ${c.hidden ? 'something hidden' : 'everything visible'}, ${errors} error(s), headers ${seen.join()}, pixels ${JSON.stringify(px)}`)
}
fs.rmSync(dir, { recursive: true, force: true })
console.log(`${Object.keys(CASES).length} cases, ${bad} disagreements`)
process.exit(bad ? 1 : 0)
