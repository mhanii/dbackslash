// @ts-check

import { listAnchors, resolveAnchor } from '../latex/structure.js'
import { analyzePdf } from '../pdf/facts.js'

/**
 * Symbolic checkers for requirement leaves. Each takes the leaf's params and
 * a check environment and returns {pass, evidence}. No LLM is involved: a
 * leaf passes or fails on what the source, the compile log or the PDF show.
 *
 * @typedef {Object} CheckEnv
 * @property {Record<string, string>} files              path → content
 * @property {string} mainPath                           root document
 * @property {() => Promise<{errors: any[], warnings: any[], pageCount: number|null, success: boolean}>} compile
 * @property {() => Promise<{fonts: Record<string, {family: string, size: number}>, pages: Array<{number: number, height: number, spans: Array<{top: number, text: string, font: string}>}>, fontNames: string[]} | null>} pdf
 */

/** Metric-compatible substitutes TeX Live uses for common office fonts. */
const FONT_ALIASES = {
  // Carlito embeds under the PostScript name Crlt (seen live in CLSI output).
  calibri: ['calibri', 'carlito', 'crlt'],
  cambria: ['cambria', 'caladea'],
  arial: ['arial', 'arimo', 'liberationsans', 'helvetica', 'nimbussans', 'texgyreheros'],
  helvetica: ['helvetica', 'nimbussans', 'texgyreheros', 'arial', 'arimo'],
  'times new roman': ['timesnewroman', 'times', 'tinos', 'liberationserif', 'nimbusrom', 'texgyretermes', 'termes'],
  times: ['times', 'tinos', 'liberationserif', 'nimbusrom', 'texgyretermes', 'termes'],
  palatino: ['palatino', 'texgyrepagella', 'pagella', 'urwpalladio', 'palladio'],
  'computer modern': ['cmr', 'lmroman', 'latinmodern'],
}

/** @param {string} s */
const norm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/**
 * The text a source check looks at: one file, optionally narrowed to an anchor.
 *
 * @param {any} params
 * @param {CheckEnv} env
 */
function sourceText(params, env) {
  const path = params.path ?? env.mainPath
  const content = env.files[path]
  if (content == null) return { text: null, where: path }
  if (!params.anchor) return { text: content, where: path }
  const a = resolveAnchor(content, params.anchor)
  return a
    ? { text: content.slice(a.from, a.to), where: `${path} ${params.anchor}` }
    : { text: null, where: `${path} ${params.anchor}` }
}

/** All files concatenated (for checks that may hit any \input part). */
/** The scoped text when params name a file or anchor, else all source. */
const scopedSource = (params, env) => (params.path || params.anchor ? sourceText(params, env) : { text: allSource(env), where: 'source' })

function allSource(env) {
  return Object.values(env.files).join('\n')
}

/** @param {string} spec */
export function countColumns(spec) {
  const cleaned = spec
    .replace(/[@!<>]\{[^{}]*\}/g, '')
    .replace(/\*\{(\d+)\}\{([^{}]*)\}/g, (_, n, inner) => inner.repeat(Number(n)))
    .replace(/[pmbw]\{[^{}]*\}(\{[^{}]*\})?/g, 'p')
    .replace(/\{[^{}]*\}/g, '')
  return (cleaned.match(/[lcrpXSL]/g) ?? []).length
}

/** @param {string} body */
export function countRows(body) {
  return body
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map(r =>
      r
        .replace(/\\(hline|toprule|midrule|bottomrule|cline\{[^}]*\}|cmidrule(\([^)]*\))?\{[^}]*\}|rowcolor(\[[^\]]*\])?\{[^}]*\}|endhead|endfirsthead|endfoot|endlastfoot)/g, '')
        .replace(/%[^\n]*/g, '')
        .trim()
    )
    .filter(r => r.length > 0).length
}

/** @type {Record<string, (params: any, env: CheckEnv) => Promise<{pass: boolean, evidence: string}>>} */
export const CHECKERS = {
  async source_contains(params, env) {
    const { text, where } = scopedSource(params, env)
    if (text == null) return { pass: false, evidence: `${where} not found` }
    const found = text.includes(String(params.text ?? ''))
    const pass = params.absent ? !found : found
    return { pass, evidence: `${JSON.stringify(params.text)} ${found ? 'present' : 'absent'} in ${where}` }
  },

  async source_regex(params, env) {
    const { text, where } = scopedSource(params, env)
    if (text == null) return { pass: false, evidence: `${where} not found` }
    let re
    try {
      re = new RegExp(String(params.pattern), params.flags ?? '')
    } catch {
      return { pass: false, evidence: `invalid pattern ${params.pattern}` }
    }
    const found = re.test(text)
    return { pass: params.absent ? !found : found, evidence: `/${params.pattern}/ ${found ? 'matches' : 'does not match'} ${where}` }
  },

  async package_loaded(params, env) {
    const name = String(params.name ?? '')
    const re = /\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g
    const loaded = []
    for (const m of allSource(env).matchAll(re)) loaded.push(...m[1].split(',').map(s => s.trim()))
    const pass = loaded.includes(name)
    return { pass, evidence: pass ? `${name} loaded` : `${name} not loaded (loaded: ${loaded.join(', ') || 'none'})` }
  },

  async env_count(params, env) {
    const name = String(params.name ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const { text, where } = scopedSource(params, env)
    if (text == null) return { pass: false, evidence: `${where} not found` }
    const n = (text.match(new RegExp(`\\\\begin\\s*\\{${name}\\}`, 'g')) ?? []).length
    const min = params.min ?? (params.equals ?? 1)
    const max = params.max ?? params.equals ?? Infinity
    return { pass: n >= min && n <= max, evidence: `${n} ${params.name} environment(s), expected ${min}..${max === Infinity ? '∞' : max}` }
  },

  // Text paragraphs (latex/structure.js par:k) in a file or anchor.
  async paragraph_count(params, env) {
    const { text, where } = sourceText(params, env)
    if (text == null) return { pass: false, evidence: `${where} not found` }
    const n = listAnchors(text).filter(a => a.kind === 'paragraph').length
    const min = params.min ?? params.equals ?? 0
    const max = params.max ?? params.equals ?? Infinity
    return { pass: n >= min && n <= max, evidence: `${n} paragraph(s) in ${where}, expected ${min}..${max === Infinity ? '∞' : max}` }
  },

  async table_dims(params, env) {
    const { text: src, where } = scopedSource(params, env)
    if (src == null) return { pass: false, evidence: `${where} not found` }
    const re = /\\begin\s*\{(tabular\*?|tabularx|longtable|tblr|xltabular)\}\s*(\{[^{}]*\}\s*)?(\[[^\]]*\]\s*)?\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}([\s\S]*?)\\end\s*\{\1\}/g
    const tables = [...src.matchAll(re)]
    const index = (params.index ?? 1) - 1
    const t = tables[index]
    if (!t) return { pass: false, evidence: `no table #${index + 1} (found ${tables.length})` }
    const cols = countColumns(t[4])
    const rows = countRows(t[5])
    const rowsOk = params.rows == null || rows === params.rows || rows === params.rows + 1
    const colsOk = params.cols == null || cols === params.cols
    return { pass: rowsOk && colsOk, evidence: `table #${index + 1} is ${rows} rows (incl. header) × ${cols} columns; expected ${params.rows ?? '?'} × ${params.cols ?? '?'}` }
  },

  async compile_clean(params, env) {
    const c = await env.compile()
    const n = c.errors?.length ?? 0
    return { pass: c.success && n === 0, evidence: c.success ? `${n} compile error(s)${n ? `: ${c.errors.slice(0, 2).map(e => e.message).join(' | ')}` : ''}` : 'compile failed' }
  },

  async refs_resolved(params, env) {
    const c = await env.compile()
    // only reference/citation warnings ("Font shape ... undefined" is not one)
    const undef = (c.warnings ?? []).filter(w => /(Reference|Citation) [`'][^']*' (on page \d+ )?undefined|There were undefined references/i.test(w.message ?? ''))
    return { pass: undef.length === 0, evidence: undef.length ? undef.slice(0, 3).map(w => w.message).join(' | ') : 'all references and citations resolved' }
  },

  async pdf_page_count(params, env) {
    const c = await env.compile()
    const n = c.pageCount
    if (n == null) return { pass: false, evidence: 'no PDF' }
    const min = params.min ?? params.equals ?? 1
    const max = params.max ?? params.equals ?? Infinity
    return { pass: n >= min && n <= max, evidence: `${n} page(s), expected ${min}..${max === Infinity ? '∞' : max}` }
  },

  async pdf_text_on_page(params, env) {
    const pdf = await env.pdf()
    if (!pdf) return { pass: false, evidence: 'no PDF' }
    const want = norm(String(params.text ?? ''))
    const pages = pdf.pages.filter(p => norm(p.spans.map(s => s.text).join(' ')).includes(want)).map(p => p.number)
    const pass = params.page == null ? pages.length > 0 : pages.includes(params.page)
    return { pass, evidence: pages.length ? `found on page(s) ${pages.join(', ')}` : 'text not found in PDF' }
  },

  async pdf_font(params, env) {
    const pdf = await env.pdf()
    if (!pdf) return { pass: false, evidence: 'no PDF' }
    const wanted = String(params.family ?? '')
    const accept = FONT_ALIASES[wanted.toLowerCase()] ?? [norm(wanted)]
    const used = [...new Set([...Object.values(pdf.fonts).map(f => f.family), ...pdf.fontNames.map(n => n.replace(/^[A-Z]{6}\+/, ''))])]
    const pass = used.some(u => accept.some(a => norm(u).includes(a)))
    return { pass, evidence: `fonts in PDF: ${used.slice(0, 8).join(', ')}` }
  },

  async pdf_text_position(params, env) {
    const pdf = await env.pdf()
    if (!pdf) return { pass: false, evidence: 'no PDF' }
    const want = norm(String(params.text ?? ''))
    for (const page of pdf.pages) {
      if (params.page != null && page.number !== params.page) continue
      const span = page.spans.find(s => norm(s.text).includes(want))
      if (!span) continue
      const rel = span.top / page.height
      const pos = rel < 0.33 ? 'top' : rel > 0.67 ? 'bottom' : 'middle'
      return { pass: pos === params.position, evidence: `found on page ${page.number} at ${Math.round(rel * 100)}% height (${pos})` }
    }
    return { pass: false, evidence: 'text not found in PDF' }
  },

  // A layout issue type from pdf/facts.js must not occur (optionally on one
  // page): overflow, image_overflow, stranded_heading, lines_before_heading,
  // float_after_reference, overfull_box, missing_file, undefined_reference,
  // empty_page.
  async pdf_no_issue(params, env) {
    const pdf = await env.pdf()
    if (!pdf) return { pass: false, evidence: 'no PDF' }
    const facts = analyzePdf(pdf, await env.compile(), env.files)
    if (PAGE_ISSUES.has(params.issue) && !facts.exactPages) {
      return { pass: false, evidence: `${params.issue} cannot be checked: the build has no SyncTeX page data` }
    }
    const hits = facts.issues.filter(
      i => i.type === params.issue && (params.page == null || i.page == null || i.page === params.page)
    )
    return { pass: hits.length === 0, evidence: hits.length ? hits.slice(0, 3).map(i => i.detail).join(' | ') : `no ${params.issue}` }
  },
}

/** pdf/facts.js issues that exist only with exact page data (SyncTeX). */
const PAGE_ISSUES = new Set(['stranded_heading', 'lines_before_heading', 'float_after_reference', 'empty_page'])
/** Checks that can be restricted to a requirement's scope (file/anchor). */
const SCOPABLE = new Set(['source_contains', 'source_regex', 'paragraph_count', 'env_count', 'table_dims'])
/** Checks about the whole build, which a scope does not change. */
const PROJECT_WIDE = new Set(['package_loaded', 'compile_clean', 'refs_resolved', 'pdf_page_count', 'pdf_no_issue'])

/**
 * Run every leaf; returns results in leaf order. A leaf's scope restricts a
 * source check to that region; a PDF check cannot see regions, so a scoped
 * one fails as unprovable instead of passing on a match elsewhere.
 *
 * @param {any[]} leafNodes
 * @param {CheckEnv} env
 */
export async function runChecks(leafNodes, env) {
  const results = []
  for (const leaf of leafNodes) {
    const kind = leaf.check.kind
    const fn = CHECKERS[kind]
    let params = leaf.check.params ?? {}
    const sc = leaf.scope
    const regional = sc?.path && sc.anchor && sc.anchor !== 'file' && params.path == null && params.anchor == null
    let r
    if (sc?.path && params.path == null && params.anchor == null && SCOPABLE.has(kind)) params = { ...params, path: sc.path, anchor: sc.anchor ?? undefined }
    else if (regional && fn && !PROJECT_WIDE.has(kind)) r = { pass: false, evidence: `${kind} looks at the whole PDF; it cannot prove this about ${sc.path} ${sc.anchor}` }
    try {
      r ??= fn ? await fn(params, env) : { pass: false, evidence: `unknown check ${kind}` }
    } catch (err) {
      r = { pass: false, evidence: `check error: ${err.message}` }
    }
    results.push({ id: leaf.id, text: leaf.text, kind: leaf.check.kind, ...r })
  }
  return results
}
