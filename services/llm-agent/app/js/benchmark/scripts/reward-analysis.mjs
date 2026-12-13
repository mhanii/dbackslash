#!/usr/bin/env node
// @ts-check

// Cost-normalised comparison of the OP2a technique arms (doc/op2a-results.md).
//
// Reads the per-task rows in runs/{hard,avg}-<arm>.jsonl, prices every task
// from its token counts, and scores each arm on a single scalar reward
//
//   reward = -(mean residual errors) - lambda * (mean cost in USD)
//
// so quality and cost sit on one axis. Also reports the Pareto frontier over
// (cost, errors) and, per arm, the break-even price of one residual error
// against the one-shot baseline: the USD value you must place on avoiding a
// single LaTeX error for that arm to beat direct-llm. Emits a two-panel SVG
// scatter of the same data.
//
// Usage:
//   node services/llm-agent/app/js/benchmark/scripts/reward-analysis.mjs \
//     [--runs-dir <dir>] [--svg <path>] [--lambda <errors per USD>]
//
// Defaults: runs-dir = ../runs, svg = <runs-dir>/reward-analysis.svg,
// lambda = 100 (one residual error is worth one cent).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { calcCostUsd } from '../../cost/priceTable.js'

/** A weekday hour in DeepSeek's peak window. */
const PEAK = new Date('2026-12-14T02:00:00Z')

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const BUCKETS = [
  { key: 'hard', title: 'TeXpert Hard' },
  { key: 'avg', title: 'TeXpert Average' },
]

// Fixed order; the categorical hue follows the technique class, never the arm.
const ARMS = [
  { file: 'direct-llm-t0', label: 'direct-llm', cls: 'baseline' },
  { file: 'bench-base', label: 'base', cls: 'no-compiler' },
  { file: 'bench-cot', label: 'cot', cls: 'no-compiler' },
  { file: 'bench-selfcritique', label: 'selfcritique', cls: 'no-compiler' },
  { file: 'bench-react', label: 'react', cls: 'compiler' },
  { file: 'bench-refine', label: 'refine', cls: 'compiler' },
  { file: 'bench-multi', label: 'multi', cls: 'compiler' },
]

const CLASS_COLOR = {
  baseline: '#2a78d6',
  'no-compiler': '#eb6834',
  compiler: '#1baf7a',
}

function parseArgs(argv) {
  const args = { runsDir: path.resolve(__dirname, '../runs'), lambda: 100 }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--runs-dir') args.runsDir = path.resolve(argv[++i])
    else if (a === '--svg') args.svg = path.resolve(argv[++i])
    else if (a === '--lambda') args.lambda = Number(argv[++i])
    else throw new Error(`unknown argument ${a}`)
  }
  args.svg ??= path.join(args.runsDir, 'reward-analysis.svg')
  return args
}

function readRows(file) {
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))
}

function mean(xs) {
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

function summariseArm(rows) {
  const bad = rows.filter(r =>
    ['pipeline-error', 'harness-error'].includes(r.compile.compileStatus)
  )
  if (bad.length) {
    throw new Error(
      `${bad.length} pipeline/harness-error rows; refusing to score`
    )
  }
  const errors = rows.map(r => r.compile.errorCount)
  // saved rows keep no call times: price every one at the peak rate, so a report is the same at any hour
  const cost = rows.map(r =>
    calcCostUsd(r.config.model, r.tokens.input, r.tokens.output, 0, PEAK)
  )
  // a failed judge (score null) is not a score
  const judged = rows.filter(r => typeof r.judge?.score === 'number' && r.judge.score >= 0)
  return {
    n: rows.length,
    meanErrors: mean(errors),
    zeroErrorRate: errors.filter(e => e === 0).length / rows.length,
    compilePassRate:
      rows.filter(r => r.compile.compileSuccess).length / rows.length,
    judgeMean: judged.length ? mean(judged.map(r => r.judge.score)) : null,
    meanCostUsd: mean(cost),
    meanLlmCalls: mean(
      rows.map(r => r.steps.filter(s => s.name === 'llm-call').length)
    ),
  }
}

// Minimise both cost and errors. An arm is dominated if another arm is no
// worse on both and strictly better on at least one.
function markPareto(arms) {
  for (const a of arms) {
    a.pareto = !arms.some(
      b =>
        b !== a &&
        b.meanCostUsd <= a.meanCostUsd &&
        b.meanErrors <= a.meanErrors &&
        (b.meanCostUsd < a.meanCostUsd || b.meanErrors < a.meanErrors)
    )
  }
}

function analyseBucket(bucket, args) {
  const arms = ARMS.map(arm => {
    const file = path.join(args.runsDir, `${bucket.key}-${arm.file}.jsonl`)
    return { ...arm, ...summariseArm(readRows(file)) }
  })
  markPareto(arms)
  const base = arms.find(a => a.cls === 'baseline')
  for (const a of arms) {
    a.reward = -a.meanErrors - args.lambda * a.meanCostUsd
    const dErr = base.meanErrors - a.meanErrors
    const dCost = a.meanCostUsd - base.meanCostUsd
    // Price per avoided error at which this arm ties the baseline. Undefined
    // when the arm removes no errors (it can never be worth its cost) or is
    // cheaper than the baseline (it wins at any price).
    a.breakEvenUsdPerError =
      dErr > 0 && dCost > 0 ? dCost / dErr : dErr > 0 ? 0 : null
  }
  return { ...bucket, arms }
}

function fmtUsd(x) {
  return `$${x.toFixed(4)}`
}

function renderMarkdown(buckets, lambda) {
  const out = []
  for (const b of buckets) {
    const n = b.arms[0].n
    out.push(`### ${b.title} (n=${n}), lambda = ${lambda} errors/USD`, '')
    out.push(
      '| arm | class | mean errors | zero-error | compile | judge | cost/task | LLM calls | reward | Pareto | break-even $/error |'
    )
    out.push('|---|---|---|---|---|---|---|---|---|---|---|')
    for (const a of b.arms) {
      const be =
        a.breakEvenUsdPerError === null
          ? 'never'
          : a.breakEvenUsdPerError === 0
            ? 'always'
            : fmtUsd(a.breakEvenUsdPerError)
      out.push(
        `| ${a.label} | ${a.cls} | ${a.meanErrors.toFixed(3)} | ${(a.zeroErrorRate * 100).toFixed(1)}% | ${(a.compilePassRate * 100).toFixed(1)}% | ${a.judgeMean?.toFixed(2) ?? '-'} | ${fmtUsd(a.meanCostUsd)} | ${a.meanLlmCalls.toFixed(1)} | ${a.reward.toFixed(3)} | ${a.pareto ? 'yes' : 'no'} | ${be} |`
      )
    }
    out.push('')
  }
  return out.join('\n')
}

// --- SVG -------------------------------------------------------------------

const SURFACE = '#fcfcfb'
const TEXT = '#0b0b0b'
const TEXT_2 = '#52514e'
const GRID = '#e6e5e1'
const FONT =
  'font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif"'

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
}

function niceTicks(max, count) {
  const raw = max / count
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw)
  // Extend until the last tick covers max, so no point falls off the axis.
  const ticks = [0]
  while (ticks[ticks.length - 1] < max) {
    ticks.push(+(ticks[ticks.length - 1] + step).toFixed(10))
  }
  return ticks
}

function renderPanel(bucket, x0, y0, w, h) {
  const pad = { l: 44, r: 16, t: 28, b: 40 }
  const pw = w - pad.l - pad.r
  const ph = h - pad.t - pad.b
  const maxCost = Math.max(...bucket.arms.map(a => a.meanCostUsd)) * 100 * 1.12
  const maxErr = Math.max(...bucket.arms.map(a => a.meanErrors)) * 1.15
  const xt = niceTicks(maxCost, 5)
  const yt = niceTicks(maxErr, 5)
  const xs = c => x0 + pad.l + (c / xt[xt.length - 1]) * pw
  const ys = e => y0 + pad.t + ph - (e / yt[yt.length - 1]) * ph

  const parts = []
  parts.push(
    `<text x="${x0 + pad.l}" y="${y0 + 16}" ${FONT} font-size="13" font-weight="600" fill="${TEXT}">${esc(bucket.title)} (n=${bucket.arms[0].n})</text>`
  )
  for (const v of yt) {
    parts.push(
      `<line x1="${x0 + pad.l}" x2="${x0 + pad.l + pw}" y1="${ys(v)}" y2="${ys(v)}" stroke="${GRID}" stroke-width="1"/>`,
      `<text x="${x0 + pad.l - 6}" y="${ys(v) + 4}" ${FONT} font-size="11" fill="${TEXT_2}" text-anchor="end">${v}</text>`
    )
  }
  for (const v of xt) {
    parts.push(
      `<line x1="${xs(v)}" x2="${xs(v)}" y1="${y0 + pad.t + ph}" y2="${y0 + pad.t + ph + 4}" stroke="${GRID}" stroke-width="1"/>`,
      `<text x="${xs(v)}" y="${y0 + pad.t + ph + 16}" ${FONT} font-size="11" fill="${TEXT_2}" text-anchor="middle">${v}</text>`
    )
  }
  parts.push(
    `<text x="${x0 + pad.l + pw / 2}" y="${y0 + h - 6}" ${FONT} font-size="11" fill="${TEXT_2}" text-anchor="middle">mean cost per task (US cents)</text>`,
    `<text transform="translate(${x0 + 12},${y0 + pad.t + ph / 2}) rotate(-90)" ${FONT} font-size="11" fill="${TEXT_2}" text-anchor="middle">mean residual LaTeX errors</text>`
  )

  // Pareto frontier: the non-dominated arms, joined in cost order.
  const frontier = bucket.arms
    .filter(a => a.pareto)
    .sort((a, b) => a.meanCostUsd - b.meanCostUsd)
  parts.push(
    `<polyline fill="none" stroke="${TEXT_2}" stroke-width="1.5" stroke-linejoin="round" points="${frontier.map(a => `${xs(a.meanCostUsd * 100)},${ys(a.meanErrors)}`).join(' ')}"/>`
  )

  // Direct labels. Points in the right fifth of the panel are labelled on
  // their left so text never spills into the neighbouring panel. Crowded
  // labels are stacked upward from the lowest point, since below the lowest
  // point there is only the x axis.
  const rightEdge = x0 + pad.l + pw * 0.8
  const labels = bucket.arms
    .map(a => {
      const cx = xs(a.meanCostUsd * 100)
      const flip = cx > rightEdge
      return {
        a,
        x: flip ? cx - 9 : cx + 9,
        y: ys(a.meanErrors) + 4,
        anchor: flip ? 'end' : 'start',
      }
    })
    .sort((p, q) => q.y - p.y)
  for (let i = 0; i < labels.length; i++) {
    for (let j = 0; j < i; j++) {
      const near = Math.abs(labels[i].x - labels[j].x) < 70
      if (near && labels[j].y - labels[i].y < 13) {
        labels[i].y = labels[j].y - 13
      }
    }
  }
  for (const a of bucket.arms) {
    const cx = xs(a.meanCostUsd * 100)
    const cy = ys(a.meanErrors)
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="7" fill="${SURFACE}"/>`,
      `<circle cx="${cx}" cy="${cy}" r="5" fill="${CLASS_COLOR[a.cls]}"/>`
    )
  }
  for (const l of labels) {
    parts.push(
      `<text x="${l.x}" y="${l.y}" ${FONT} font-size="11" fill="${TEXT}" text-anchor="${l.anchor}">${esc(l.a.label)}</text>`
    )
  }
  return parts.join('\n')
}

function renderSvg(buckets) {
  const W = 960
  const H = 400
  const panelW = (W - 24) / 2
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    `<rect width="${W}" height="${H}" fill="${SURFACE}"/>`,
  ]
  buckets.forEach((b, i) => {
    parts.push(renderPanel(b, 8 + i * (panelW + 8), 24, panelW, H - 48))
  })
  // Legend: technique class, fixed order.
  let lx = W - 8
  for (const [cls, color] of Object.entries(CLASS_COLOR).reverse()) {
    const label = cls.replace('-', ' ')
    lx -= label.length * 6.5 + 22
    parts.push(
      `<circle cx="${lx + 5}" cy="14" r="5" fill="${color}"/>`,
      `<text x="${lx + 15}" y="18" ${FONT} font-size="11" fill="${TEXT_2}">${esc(label)}</text>`
    )
  }
  parts.push('</svg>')
  return parts.join('\n')
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const buckets = BUCKETS.map(b => analyseBucket(b, args))
  process.stdout.write(renderMarkdown(buckets, args.lambda))
  fs.writeFileSync(args.svg, renderSvg(buckets))
  process.stderr.write(`wrote ${args.svg}\n`)
}

main()
