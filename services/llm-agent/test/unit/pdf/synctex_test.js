// @ts-check
import fs from 'node:fs'
import { expect } from 'chai'
import { decodeSynctex, pagesOfLines } from '../../../app/js/pdf/synctex.js'

// real pdflatex SyncTeX of fixtures/page-breaks.json (its .tex is inside)
const { pdf } = JSON.parse(fs.readFileSync(new URL('./fixtures/page-breaks.json', import.meta.url), 'utf8'))

describe('pdf/synctex', function () {
  const recs = /** @type {import('../../../app/js/pdf/synctex.js').SyncRecord[]} */ (decodeSynctex(pdf.synctex))

  it('maps inputs to project paths and splits the text block from header and footer', function () {
    expect(new Set(recs.map(r => r.file))).to.deep.equal(new Set(['main.tex']))
    // every page has a footer (page number) outside the text block
    for (const page of [1, 2, 3, 4]) expect(recs.some(r => r.page === page && !r.inBlock)).to.equal(true)
  })

  it('finds rows: the heading, and the paragraph lines on both sides of the break', function () {
    const rows = page => recs.filter(r => r.page === page && r.row).map(r => r.line)
    expect(rows(1)).to.deep.equal([4]) // \section{Stranded}
    // the paragraph ends on blank line 13 (its rows link there), then \section{Carried}
    expect(rows(3).slice(0, 2)).to.deep.equal([13, 14])
  })

  it('maps source lines to pages, text block only', function () {
    expect(pagesOfLines(recs, 'main.tex', 4)).to.deep.equal([1])
    expect(pagesOfLines(recs, 'main.tex', 13)).to.deep.equal([2, 3])
    expect(pagesOfLines(recs, 'main.tex', 18)).to.deep.equal([4])
  })

  it('returns null for a missing or corrupt file', function () {
    expect(decodeSynctex(null)).to.equal(null)
    expect(decodeSynctex('bm90IGd6aXA=')).to.equal(null)
  })
})
