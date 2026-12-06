// @ts-check

import { compileAndCheck } from '../tools/compile_and_check.js'
import { fetchDocContent } from '../tools/scope.js'
import { fetchPdfText } from '../pdf/fetch.js'

/**
 * Check environment over the live project: current text files, and a single
 * compile + PDF layout fetched lazily (only if some leaf needs them).
 *
 * @param {import('../types.js').RunContext} ctx
 * @returns {Promise<import('./checkers.js').CheckEnv>}
 */
export async function buildCheckEnv(ctx) {
  /** @type {Record<string, string>} */
  const files = {}
  for (const f of ctx.context?.files ?? []) {
    if ('binary' in f) continue
    const content = await fetchDocContent(ctx, f.docId)
    if (content != null) files[f.path] = content
  }
  const mainPath =
    'main.tex' in files
      ? 'main.tex'
      : (Object.keys(files).find(p => files[p].includes('\\documentclass')) ?? Object.keys(files)[0])
  let compiled
  let pdf
  const compile = () => (compiled ??= compileAndCheck({}, ctx))
  return {
    files,
    mainPath,
    compile,
    pdf: () =>
      (pdf ??= compile().then(c => (c.success || c.pageCount ? fetchPdfText(ctx).catch(() => null) : null))),
  }
}
