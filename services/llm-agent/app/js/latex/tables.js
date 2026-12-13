// @ts-check

import { maskComments, matchBrace } from './structure.js'

const GROUP = String.raw`\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}`
// the width some tables take before their columns
const WIDTH = String.raw`(?:(?<=\{(?:tabular\*|tabularx|xltabular)\}\s*(?:\[[^\]]*\]\s*)?)${GROUP}\s*)?`
const TABLE = new RegExp(String.raw`\\begin\s*\{(tabular\*?|tabularx|longtable|xltabular|tblr|longtblr)\}\s*(?:\[[^\]]*\]\s*)?${WIDTH}(?:\[[^\]]*\]\s*)?(?:${GROUP})?([\s\S]*?)\\end\s*\{\1\}`, 'g')
// not cells: rules, colours and captions, with their arguments
const DECORATION = new RegExp(String.raw`\\(?:hline|hhline|Xhline|cline|toprule|midrule|bottomrule|cmidrule|specialrule|addlinespace|rowcolor|caption|label)\*?\s*(?:\([^)]*\)|\[[^\]]*\]|${GROUP}|\s)*`, 'g')

/**
 * Rows (the header included) and columns of every table of a source, counted
 * on its cells. A longtable's header is written once per kind of page; it
 * counts once, and its footers do not count.
 *
 * @param {string} text
 */
export function tableSizes(text) {
  return [...maskComments(text).matchAll(TABLE)].map(m => {
    const parts = cells(m[2]).split(/\\end(?:first|even)?head\b|\\end(?:last)?foot\b/)
    const rows = (parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts)
      .flatMap(p => p.split(/(?:\\\\|\\tabularnewline\b)\*?(?:\s*\[[^\]]*\])?/))
      .map(r => r.replace(DECORATION, ''))
      .filter(r => r.trim())
    return { rows: rows.length, cols: Math.max(0, ...rows.map(columns)) }
  })
}

/** Environments inside cells (lists, minipages) have their own & and \\. */
function cells(body) {
  const flat = body.replace(/\\begin\s*\{([^}]+)\}(?:(?!\\begin\s*\{)[\s\S])*?\\end\s*\{\1\}/g, 'x')
  return flat === body ? body : cells(flat)
}

const columns = row => [...row.matchAll(/\\multicolumn\s*\{(\d+)\}/g)].reduce((n, m) => n + Number(m[1]) - 1, 1 + (row.match(/(?<!\\)&/g) ?? []).length)

// a text width, in pt: only ratios matter, and widths given as a share of it are compared with fixed ones
const LINE = 345
const UNITS = { pt: 1, bp: 1.00375, mm: 2.84528, cm: 28.4528, in: 72.27, em: 10, ex: 4.3 }
const SPEC = new RegExp(String.raw`\\begin\s*\{(tabular\*?|tabularx|longtable|xltabular|tblr|longtblr)\}\s*(?:\[[^\]]*\]\s*)?(${GROUP})\s*(?:\[[^\]]*\]\s*)?(${GROUP})?`, 'g')

/** A length in pt, or null when it is not a plain one. @param {string} text */
function length(text) {
  // \dimexpr 0.2\linewidth-2\tabcolsep\relax: the column with the space around it is that share
  const padded = text.match(/^\s*\\dimexpr\s*([\d.]*\s*\\(?:linewidth|textwidth|columnwidth|hsize))(?:\s*-\s*[\d.]*\s*\\(?:tabcolsep|arrayrulewidth))*\s*(?:\\relax)?\s*$/)
  if (padded) return length(padded[1])
  const share = text.match(/^\s*([\d.]*)\s*\\(?:linewidth|textwidth|columnwidth|hsize)\b/)
  if (share) return (share[1] ? Number(share[1]) : 1) * LINE
  const fixed = text.match(/^\s*([\d.]+)\s*(pt|bp|mm|cm|in|em|ex)\b/)
  return fixed ? Number(fixed[1]) * UNITS[fixed[2]] : null
}

const inner = group => group.slice(1, -1)

/**
 * The columns of a column spec: a fixed width in pt, a share of what is left
 * (X), or neither (l, c, r and the like, as wide as their text).
 * @param {string} spec
 * @returns {Array<{width: number|null, share: number|null}>}
 */
function columnsOf(spec) {
  const expanded = spec.replace(new RegExp(String.raw`\*\s*\{(\d+)\}\s*(${GROUP})`, 'g'), (_, n, s) => inner(s).repeat(Number(n)))
  /** @type {Array<{width: number|null, share: number|null}>} */
  const cols = []
  let hsize = 1
  const token = new RegExp(String.raw`([><@!])\s*(${GROUP})|([pmbw])\s*(?:\{[^{}]*\}\s*)?(${GROUP})|X\s*(\[[^\]]*\])?|Q\s*\[([^\]]*)\]|([a-zA-Z])`, 'g')
  for (const m of expanded.matchAll(token)) {
    if (m[1]) {
      const h = m[1] === '>' && m[2].match(/\\hsize\s*=\s*([\d.]+)\s*\\hsize/)
      if (h) hsize = Number(h[1])
    } else if (m[3]) cols.push({ width: length(inner(m[4])), share: null })
    else if (m[0].startsWith('X')) {
      const n = m[5]?.match(/-?[\d.]+/)
      cols.push({ width: null, share: n ? Math.abs(Number(n[0])) : hsize })
      hsize = 1
    } else if (m[6] != null) cols.push({ width: length(m[6].match(/wd\s*=\s*([^,]+)/)?.[1] ?? ''), share: null })
    else cols.push({ width: null, share: null })
  }
  return cols
}

/**
 * The width of every column of every table of a source, in pt; null where a
 * column has none of its own.
 * @param {string} text
 * @returns {Array<Array<number|null>>}
 */
export function columnWidths(text) {
  return [...maskComments(text).matchAll(SPEC)].map(m => {
    const [env, first, second] = [m[1], m[2], m[3]]
    const tblr = env.endsWith('tblr')
    const spec = tblr ? (inner(first).match(new RegExp(String.raw`colspec\s*=\s*(${GROUP})`))?.[1].slice(1, -1) ?? inner(first)) : inner(second && /\*|x/.test(env) ? second : first)
    const total = second && /\*|x/.test(env) ? (length(inner(first)) ?? LINE) : LINE
    const cols = columnsOf(spec)
    const fixed = cols.reduce((n, c) => n + (c.width ?? 0), 0)
    const shares = cols.reduce((n, c) => n + (c.share ?? 0), 0)
    return cols.map(c => c.width ?? (c.share != null ? (Math.max(total - fixed, 0) * c.share) / shares : null))
  })
}

/** The first row with the rule under it, or ''. A \\ inside braces (\makecell) ends no row. @param {string} rows */
function ruledRow(rows) {
  let i = 0
  while (i < rows.length && !rows.startsWith('\\\\', i)) {
    if (rows.startsWith('\\begin', i)) return ''
    if (rows[i] === '{') {
      i = matchBrace(rows, i)
      if (i === -1) return ''
    } else i += rows[i] === '\\' ? 2 : 1
  }
  const rule = /^\\\\(?:\[[^\]]*\])?\s*(?:\\midrule|\\hline)(?![a-zA-Z])/.exec(rows.slice(i))
  return rule ? rows.slice(0, i + rule[0].length) : ''
}

/**
 * The table of a float as one that continues on the next page, with its caption
 * and its header on every page: null when the float has more than settings, a
 * caption and one table.
 * @param {string} float
 * @returns {string|null}
 */
export function breakTable(float) {
  const body = /^\\begin\{table\}(?:\[[^\]]*\])?([\s\S]*)\\end\{table\}$/.exec(float)?.[1]
  const begin = /\\begin\{(tabularx|tabular)\}(?:\[[^\]]*\])?/.exec(body ?? '')
  if (!body || !begin) return null
  const [, env] = begin
  let at = begin.index + begin[0].length
  // the width of a tabularx, and the columns
  for (let i = env === 'tabularx' ? 2 : 1; i; i--) {
    const open = body.indexOf('{', at)
    if (open === -1 || body.slice(at, open).trim()) return null
    at = matchBrace(body, open)
    if (at === -1) return null
  }
  // where it ends: there may be tables in its cells
  let depth = 0
  const end = [...body.matchAll(new RegExp(`\\\\(begin|end)\\{${env}\\}`, 'g'))].find(m => (depth += m[1] === 'begin' ? 1 : -1) === 0)?.index ?? -1
  if (end < at) return null
  const rows = body.slice(at, end)
  let caption = ''
  const around = [body.slice(0, begin.index), body.slice(end + `\\end{${env}}`.length)].map(text => {
    const found = /\\caption\*?\s*(?:\[[^\]]*\])?\s*\{/.exec(text)
    const stop = found ? matchBrace(text, found.index + found[0].length - 1) : -1
    if (!found || stop === -1) return text
    caption = text.slice(found.index, stop)
    return text.slice(0, found.index) + text.slice(stop)
  })
  const label = /\\label\s*\{[^{}]*\}/
  const labels = around.map(text => label.exec(text)?.[0] ?? '').join('')
  const [before, after] = around.map(text => text.replace(label, '').replace(/\\centering\b/, '').trim())
  if (/\\begin\b|\\(resize|scale|make|par)box\b|\\caption/.test(maskComments(before + after)) || matchBrace(`{${before}}`, 0) !== before.length + 2) return null
  // the first row, if a rule is under it and rows follow
  const first = ruledRow(rows)
  const header = rows.slice(first.length).includes('\\\\') ? first : ''
  const repeated = header && !/\\(label|footnote)\b/.test(header) ? `${header.trim()}\n\\endfirsthead\n${header.trim()}\n\\endhead` : header
  const long = env === 'tabularx' ? 'xltabular' : 'longtable'
  const top = [before, `\\begin{${long}}${body.slice(begin.index + begin[0].length, at)}`, caption && `${caption}${labels}\\\\`].filter(Boolean).join('\n')
  return `{${top}\n${repeated}${rows.slice(header.length)}\\end{${long}}\n${after}\\par}`
}
