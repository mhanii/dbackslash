// @ts-check
import { expect } from 'chai'
import { analyzePdf, factsForPage } from '../../../app/js/pdf/facts.js'

const FONTS = { 0: { family: 'LMRoman10', size: 13 }, 1: { family: 'LMRoman12-Bold', size: 18 } }

/** body line helper */
const body = (top, text, left = 100, width = 500) => ({ top, left, width, height: 13, font: '0', text })
const head = (top, text) => ({ top, left: 100, width: 200, height: 18, font: '1', text })

function pdf() {
  return {
    fonts: FONTS,
    fontNames: ['ABCDEF+LMRoman10-Regular'],
    pages: [
      {
        number: 1, height: 1000, width: 800,
        spans: [
          head(100, '1 Introduction'),
          body(130, 'As shown in Figure 1, the method works.'),
          ...Array.from({ length: 20 }, (_, i) => body(150 + i * 20, `line ${i}`)),
          body(600, 'This line runs into the margin', 100, 690),
          head(900, '2 Methods'),
          body(930, 'Only one line after the heading.'),
        ],
        images: [{ top: 700, left: 100, width: 720, height: 100 }],
      },
      {
        number: 2, height: 1000, width: 800,
        spans: [
          body(100, 'carried over line one'),
          head(130, '3 Results'),
          body(160, 'Figure 1: The pipeline.'),
          ...Array.from({ length: 10 }, (_, i) => body(200 + i * 20, `more ${i}`)),
        ],
        images: [],
      },
      { number: 3, height: 1000, width: 800, spans: [], images: [] },
    ],
  }
}

describe('pdf/facts', function () {
  const facts = analyzePdf(pdf(), {
    typesetting: [{ message: 'Overfull \\hbox (12.5pt too wide) in paragraph at lines 10--12', file: 'main.tex', line: 10 }],
    warnings: [{ message: "Reference `fig:x' on page 1 undefined on input line 4." }],
    errors: [{ message: "LaTeX Error: File `plot.png' not found." }],
  })
  /** @param {string} type */
  const ofType = type => facts.issues.filter(i => i.type === type)

  it('derives the body font size and pages', function () {
    expect(facts.bodyFontSize).to.equal(13)
    expect(facts.pageCount).to.equal(3)
    expect(facts.pages[0].headings).to.deep.equal(['1 Introduction', '2 Methods'])
  })

  it('flags text and images past the text area', function () {
    expect(ofType('overflow').map(i => i.page)).to.deep.equal([1])
    expect(ofType('image_overflow')).to.have.lengthOf(1)
  })

  it('flags a heading stranded at the bottom of a page', function () {
    expect(ofType('stranded_heading')[0].detail).to.include('2 Methods')
  })

  it('counts paragraph lines carried over before a heading', function () {
    expect(ofType('lines_before_heading')[0]).to.include({ page: 2 })
    expect(ofType('lines_before_heading')[0].detail).to.include('1 line(s)')
  })

  it('flags a float placed after its first reference', function () {
    expect(facts.floats).to.deep.include({ float: 'figure 1', captionPage: 2, firstRefPage: 1 })
    expect(ofType('float_after_reference')).to.have.lengthOf(1)
  })

  it('reads overfull boxes, missing files and undefined refs from the log', function () {
    expect(ofType('overfull_box')).to.have.lengthOf(1)
    expect(ofType('missing_file')).to.have.lengthOf(1)
    expect(ofType('undefined_reference')).to.have.lengthOf(1)
  })

  it('flags empty pages and filters by page', function () {
    expect(ofType('empty_page').map(i => i.page)).to.deep.equal([3])
    const p2 = factsForPage(facts, 2)
    expect(p2.page?.firstLine).to.equal('carried over line one')
    expect(p2.issues.every(i => i.page === 2 || i.page == null)).to.equal(true)
  })
})
