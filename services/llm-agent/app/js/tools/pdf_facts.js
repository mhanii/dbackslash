// @ts-check
import { compileAndCheck } from './compile_and_check.js'
import { fetchPdfText } from '../pdf/fetch.js'
import { analyzePdf, factsForPage } from '../pdf/facts.js'

/**
 * Compile, then report deterministic facts about the PDF layout: per-page
 * lines, headings, images and fonts, floats vs their first reference, and
 * layout issues (text or images past the margin, headings stranded at the
 * bottom of a page, paragraph lines carried over before a heading, overfull
 * boxes, missing files, undefined references, empty pages).
 *
 * @param {{ page?: number }} input
 * @param {import('../types.js').RunContext} ctx
 */
export async function pdfFacts({ page } = {}, ctx) {
  const log = await compileAndCheck({}, ctx)
  const pdf = await fetchPdfText(ctx)
  if (!pdf) {
    return { compiled: log.success, error: 'No PDF was produced.', errors: (log.errors ?? []).slice(0, 5).map(e => e.message) }
  }
  const facts = analyzePdf(pdf, log)
  if (page != null) {
    if (page < 1 || page > facts.pageCount) return `Page ${page} is out of range (the PDF has ${facts.pageCount} pages).`
    return factsForPage(facts, page)
  }
  return facts
}
