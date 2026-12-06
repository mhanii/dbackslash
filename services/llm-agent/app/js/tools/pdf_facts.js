// @ts-check
import { buildCheckEnv } from '../requirements/env.js'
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
  const env = await buildCheckEnv(ctx)
  const log = await env.compile()
  const pdf = await env.pdf()
  if (!pdf) {
    return { compiled: log.success, error: 'No PDF was produced.', errors: (log.errors ?? []).slice(0, 5).map(e => e.message) }
  }
  const facts = analyzePdf(pdf, log, env.files)
  if (page != null) {
    if (page < 1 || page > facts.pageCount) return `Page ${page} is out of range (the PDF has ${facts.pageCount} pages).`
    return factsForPage(facts, page)
  }
  return facts
}
