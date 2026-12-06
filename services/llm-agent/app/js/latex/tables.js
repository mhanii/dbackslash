// @ts-check

import { maskComments } from './structure.js'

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
