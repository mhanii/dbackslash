// @ts-check
import fs from 'node:fs'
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

  it('derives the body font size and pages; no page-level facts without SyncTeX', function () {
    expect(facts.bodyFontSize).to.equal(13)
    expect(facts.pageCount).to.equal(3)
    expect(facts.exactPages).to.equal(false)
    expect(facts.issues.map(i => i.type)).not.to.include.members(['stranded_heading', 'lines_before_heading', 'float_after_reference', 'empty_page'])
  })

  it('reports overflow exactly: TeX overfull boxes, and content outside the page', function () {
    // the 690-wide line ends at x=790, inside the 800-wide page: only TeX's report counts
    expect(ofType('overflow').map(i => i.detail)).to.deep.equal(['Overfull \\hbox (12.5pt too wide) in paragraph at lines 10--12 (main.tex:10)'])
    expect(ofType('image_overflow').map(i => i.page)).to.deep.equal([1]) // 100 + 720 > 800
  })

  it('counts every overfull box TeX reports, \\vbox too, and invents no threshold', function () {
    const f = analyzePdf(pdf(), {
      typesetting: [
        { message: 'Overfull \\hbox (0.4pt too wide) in paragraph at lines 3--4' },
        { message: 'Overfull \\vbox (6.0pt too high) has occurred while \\output is active' },
        { message: 'Underfull \\hbox (badness 10000) in paragraph at lines 5--6' },
      ],
    })
    expect(f.issues.filter(i => i.type === 'overflow').map(i => i.detail)).to.deep.equal([
      'Overfull \\hbox (0.4pt too wide) in paragraph at lines 3--4',
      'Overfull \\vbox (6.0pt too high) has occurred while \\output is active',
    ])
  })

  it('flags text that runs off the paper', function () {
    const p = pdf()
    p.pages[0].spans.push({ top: 620, left: 100, width: 750, height: 13, font: '0', text: 'off the paper' })
    expect(analyzePdf(p).issues.filter(i => i.type === 'overflow').map(i => i.page)).to.deep.equal([1])
  })

  it('reads overfull boxes, missing files and undefined refs from the log', function () {
    expect(ofType('overfull_box')).to.have.lengthOf(1)
    expect(ofType('missing_file')).to.have.lengthOf(1)
    expect(ofType('undefined_reference')).to.have.lengthOf(1)
  })

  it('filters by page', function () {
    const p2 = factsForPage(facts, 2)
    expect(p2.page?.firstLine).to.equal('carried over line one')
    expect(p2.issues.every(i => i.page === 2 || i.page == null)).to.equal(true)
  })
})

// Real pdflatex output (pdftohtml layout + SyncTeX) of small documents, see
// the .tex inside each fixture; every expectation was checked on the PDF.
const fixture = name => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const run = name => {
  const f = fixture(name)
  return analyzePdf(f.pdf, {}, { 'main.tex': f.tex })
}
const issues = (facts, type) => facts.issues.filter(i => i.type === type).map(i => i.page)

describe('pdf/facts on real builds (SyncTeX)', function () {
  it('places headings and finds a stranded heading, carried-over lines and an empty page', function () {
    const f = run('page-breaks')
    expect(f.exactPages).to.equal(true)
    expect(f.pages.map(p => p.headings)).to.deep.equal([['Stranded'], [], ['Carried'], []])
    expect(issues(f, 'stranded_heading')).to.deep.equal([1]) // \section then \clearpage
    expect(issues(f, 'lines_before_heading')).to.deep.equal([3]) // one line of the page-2 paragraph
    expect(issues(f, 'empty_page')).to.deep.equal([4]) // \mbox{} only
    expect(f.floats).to.deep.equal([{ float: 'tab:t', page: 2, firstRefPage: 2 }])
    expect(issues(f, 'float_after_reference')).to.deep.equal([])
  })

  it('flags a float placed after its first reference; a header box is not a carried-over line', function () {
    const f = run('float-late')
    expect(f.floats).to.deep.equal([{ float: 'fig:late', page: 4, firstRefPage: 1 }])
    expect(issues(f, 'float_after_reference')).to.deep.equal([4])
    expect(issues(f, 'lines_before_heading')).to.deep.equal([]) // page 2's empty header links to body line 10
    expect(issues(f, 'empty_page')).to.deep.equal([5])
  })

  it('counts images, pictures, rules and math as content; a strut or empty box is not', function () {
    // pages: image, tikzpicture, rule, \mbox{}\strut, math
    expect(issues(run('empty-kinds'), 'empty_page')).to.deep.equal([4])
  })

  it('finds the text block under hyperref wrapping boxes', function () {
    const f = run('hyperref')
    expect(f.pages.map(p => p.headings)).to.deep.equal([['Only']])
    expect(f.floats).to.deep.equal([{ float: 'tab:x', page: 1, firstRefPage: 1 }])
    expect(f.issues).to.deep.equal([])
  })

  it('reports content TeX placed past the text block without an overfull report (real build)', function () {
    // F094789B: three 0.3\textwidth minipages with 1cm gaps in \makebox[\linewidth]: TeX logs nothing
    const { tex, pdf: built } = JSON.parse(fs.readFileSync(new URL('./fixtures/makebox-overflow.json', import.meta.url), 'utf8'))
    const f = analyzePdf(built, {}, { 'main.tex': tex })
    // the images inside, at their unscaled size in the box tree (scaling is a PDF transformation), say nothing
    expect(f.issues.filter(i => i.type === 'overflow').map(i => i.detail)).to.deep.equal([
      'content from main.tex:46 reaches 11.2pt past the text block into the right margin on page 1',
    ])
  })
})

