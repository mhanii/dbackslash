// @ts-check
import { expect } from 'chai'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { chunkPdfDoc, parseOutline } from '../../../app/js/rag/chunkPdfDoc.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
// First 14 pages of `pdftotext -layout longtable.pdf` (form-feed separated)
// and the <outline> element of `pdftohtml -xml longtable.pdf`.
const TEXT = readFileSync(
  join(__dirname, 'fixtures/longtable-pages.txt'),
  'utf8'
)
const OUTLINE_XML = readFileSync(
  join(__dirname, 'fixtures/longtable-outline.xml'),
  'utf8'
)
const URL = 'https://mirror.ctan.org/macros/latex/required/tools/longtable.pdf'

describe('parseOutline', function () {
  it('returns outline items in document order with page numbers', function () {
    const items = parseOutline(OUTLINE_XML)
    expect(items[0]).to.deep.equal({ title: 'List of Tables', page: 1 })
    expect(items[1]).to.deep.equal({ title: '1 Introduction', page: 1 })
    expect(
      items.find(i => i.title === '10.5 The longtable environment')
    ).to.deep.equal({
      title: '10.5 The longtable environment',
      page: 14,
    })
  })

  it('decodes the octal escapes pdftohtml uses for backslashes', function () {
    const items = parseOutline(
      '<outline>\n<item page="18">14 The \'134fancyhdrbox command</item>\n</outline>'
    )
    expect(items).to.deep.equal([
      { title: '14 The \\fancyhdrbox command', page: 18 },
    ])
  })

  it('decodes XML entities in titles', function () {
    const items = parseOutline(
      '<outline><item page="2">3 Rules &amp; lines</item></outline>'
    )
    expect(items[0].title).to.equal('3 Rules & lines')
  })
})

describe('chunkPdfDoc', function () {
  /** @type {ReturnType<typeof chunkPdfDoc>} */
  let chunks
  before(function () {
    chunks = chunkPdfDoc({
      text: TEXT,
      outline: parseOutline(OUTLINE_XML),
      source: 'longtable',
      url: URL,
    })
  })
  const byTitle = t => chunks.find(c => c.title === t)

  it('emits one chunk per outline section, in order, with no splitting', function () {
    const titles = chunks.map(c => c.title)
    expect(titles.slice(0, 4)).to.deep.equal([
      '1 Introduction',
      '2 Chunk Size',
      '3 Counter and Caption Types',
      '4 Captions and Headings',
    ])
    expect(new Set(titles).size).to.equal(titles.length)
  })

  it('skips front-matter entries (Contents, List of Tables/Figures)', function () {
    expect(byTitle('List of Tables')).to.be.undefined
    expect(byTitle('Contents')).to.be.undefined
  })

  it('stops at the implementation part of a dtx-style manual by default', function () {
    expect(byTitle('10 The Macros')).to.be.undefined
    expect(byTitle('10.1 Initial code')).to.be.undefined
    expect(byTitle('9 Verbatim highlights from Table 1')).to.not.be.undefined
  })

  it('ends the last kept section where the implementation part starts', function () {
    const last = chunks[chunks.length - 1]
    expect(last.title).to.equal('9 Verbatim highlights from Table 1')
    expect(last.text).to.not.include('Initial code')
    expect(last.text).to.not.match(/\\ProvidesPackage\{longtable\}/)
  })

  it('can be told to keep everything (stopAt: null)', function () {
    const all = chunkPdfDoc({
      text: TEXT,
      outline: parseOutline(OUTLINE_XML),
      source: 'longtable',
      url: URL,
      stopAt: null,
    })
    expect(all.find(c => c.title === '10.1 Initial code')).to.not.be.undefined
  })

  it('section text runs from its heading to the next heading, without the next heading', function () {
    const c = byTitle('5 Multicolumn entries')
    expect(c.text.split('\n')[0]).to.equal('# 5 Multicolumn entries')
    expect(c.text).to.include(
      'The \\multicolumn command may be used in longtable in exactly the same way'
    )
    expect(c.text).to.not.match(/^\s*6\s+Adjustment\s*$/m)
    const next = byTitle('6 Adjustment')
    expect(next.text).to.not.include('\\multicolumn command may be used')
  })

  it('strips form feeds and leading indentation from the layout text', function () {
    for (const c of chunks) {
      expect(c.text).to.not.include('\f')
      expect(c.text).to.not.match(/^ {4,}\S/m)
    }
  })

  it('carries source, breadcrumb from section nesting, page deep link and stable id', function () {
    const all = chunkPdfDoc({
      text: TEXT,
      outline: parseOutline(OUTLINE_XML),
      source: 'longtable',
      url: URL,
      stopAt: null,
    })
    const sub = all.find(c => c.title === '10.2 Options')
    expect(sub.source).to.equal('longtable')
    expect(sub.breadcrumb).to.equal('longtable package > The Macros > Options')
    expect(sub.url).to.equal(`${URL}#page=12`)
    expect(sub.id).to.equal('longtable:10.2')
    const top = byTitle('5 Multicolumn entries')
    expect(top.breadcrumb).to.equal('longtable package > Multicolumn entries')
    expect(top.id).to.equal('longtable:5')
  })

  it('drops sections shorter than minChars', function () {
    const strict = chunkPdfDoc({
      text: TEXT,
      outline: parseOutline(OUTLINE_XML),
      source: 'longtable',
      url: URL,
      minChars: 100000,
    })
    expect(strict).to.have.lengthOf(0)
  })
})

describe('outlineFromText (PDFs without bookmarks)', function () {
  // First 4 pages of `pdftotext -layout booktabs.pdf`: the manual has no PDF
  // outline, so headings must be recovered from numbered heading lines.
  const BOOKTABS = readFileSync(
    join(__dirname, 'fixtures/booktabs-pages.txt'),
    'utf8'
  )

  it('recovers numbered section headings with their page', async function () {
    const { outlineFromText } =
      await import('../../../app/js/rag/chunkPdfDoc.js')
    const items = outlineFromText(BOOKTABS)
    expect(items.slice(0, 3)).to.deep.equal([
      { title: '1 Introduction', page: 1 },
      { title: '1.1 A note on terminology', page: 3 },
      { title: '2 The layout of formal tables', page: 3 },
    ])
  })

  it('ignores footnotes, list items and TOC lines that start with a number', async function () {
    const { outlineFromText } =
      await import('../../../app/js/rag/chunkPdfDoc.js')
    const titles = outlineFromText(BOOKTABS).map(i => i.title)
    expect(titles.some(t => /By Danie Els/.test(t))).to.be.false // footnote "1 By Danie Els ..."
    expect(titles.some(t => /Never, ever use vertical rules/.test(t))).to.be
      .false // "1. Never, ever ..."
    // numbering must be monotone: a heading "12 But don't use footnotes" cannot follow "2"
    expect(titles.some(t => /^12 /.test(t))).to.be.false
  })

  it('feeds chunkPdfDoc like a real outline', async function () {
    const { outlineFromText } =
      await import('../../../app/js/rag/chunkPdfDoc.js')
    const chunks = chunkPdfDoc({
      text: BOOKTABS,
      outline: outlineFromText(BOOKTABS),
      source: 'booktabs',
      url: 'https://x/booktabs.pdf',
    })
    const c = chunks.find(x => x.title === '2 The layout of formal tables')
    expect(c).to.not.be.undefined
    expect(c.text).to.include('Never, ever use vertical rules')
    expect(c.url).to.equal('https://x/booktabs.pdf#page=3')
  })
})
