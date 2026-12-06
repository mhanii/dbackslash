// @ts-check
import { compileAndCheck } from './compile_and_check.js'
import { fetchDocs } from './utils.js'
import { fetchPdfText } from '../pdf/fetch.js'
import { analyzePdf, factsForPage } from '../pdf/facts.js'

/**
 * Compile, then report exact facts about the PDF (pdf/facts.js): per-page
 * lines, headings, images and fonts, floats vs their first reference, and
 * layout issues from TeX's own reports, PDF geometry and SyncTeX.
 *
 * @param {{ page?: number }} input
 * @param {import('../types.js').RunContext} ctx
 */
export async function pdfFacts({ page } = {}, ctx) {
  const docs = await fetchDocs(ctx)
  const log = await compileAndCheck({}, ctx)
  const pdf = log.success || log.pageCount ? await fetchPdfText(ctx).catch(() => null) : null
  if (!pdf) {
    return { compiled: log.success, error: 'No PDF was produced.', errors: (log.errors ?? []).slice(0, 5).map(e => e.message) }
  }
  const facts = analyzePdf(pdf, log, Object.fromEntries(docs.map(d => [d.path, d.content])))
  if (page != null) {
    if (page < 1 || page > facts.pageCount) return `Page ${page} is out of range (the PDF has ${facts.pageCount} pages).`
    return factsForPage(facts, page)
  }
  return facts
}
