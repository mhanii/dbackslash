// @ts-check
import { expect } from 'chai'
import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { chunkLatex2e } from '../../../app/js/rag/chunkLatex2e.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
// Verbatim slices of https://tug.org/texinfohtml/latex2e.html (Texinfo 7 HTML):
// header + trimmed TOC, a section with a <dl class="table">, a section with a
// <table class="multitable">, a chapter head with only a mini-TOC, the
// `picture` section with three subsections, the long `tabular` section, and
// the start of the Index.
const HTML = readFileSync(
  join(__dirname, 'fixtures/latex2e-sample.html'),
  'utf8'
)

describe('chunkLatex2e', function () {
  /** @type {ReturnType<typeof chunkLatex2e>} */
  let chunks
  before(function () {
    chunks = chunkLatex2e(HTML)
  })

  const byAnchor = anchor => chunks.filter(c => c.anchor === anchor)

  it('emits one chunk per leaf node, keyed by the node anchor', function () {
    const anchors = new Set(chunks.map(c => c.anchor))
    expect([...anchors].sort()).to.deep.equal(
      [
        'Output-files',
        'Font-sizes',
        'Environments', // chapter head with real intro prose
        'picture',
        'g_t_005cput',
        'g_t_005cmultiput',
        'g_t_005cqbezier',
        'tabular',
      ].sort()
    )
  })

  it('skips the top node, tables of contents and the Index', function () {
    for (const c of chunks) {
      expect(c.anchor).to.not.match(
        /^(Top|SEC_Contents|SEC_Shortcontents|Index)$/
      )
      expect(c.text).to.not.include('Short Table of Contents')
      expect(c.text).to.not.include('Jump to:')
    }
  })

  it('drops nodes whose own body is only a mini-TOC (the "Layout" chapter head)', function () {
    expect(byAnchor('Layout')).to.have.lengthOf(0)
  })

  it('strips the nav panel, mini-TOC and pilcrow anchors from the text', function () {
    const [c] = byAnchor('g_t_005cmultiput')
    expect(c.text).to.not.match(/Next:|Previous:|Up:/)
    expect(c.text).to.not.include('¶')
    expect(c.text).to.not.include('Contents]')
    const [pic] = byAnchor('picture')
    // mini-toc lists the subsections; the chunk must not contain that list
    expect(pic.text).to.not.match(/^- \\put$/m)
  })

  it('decodes HTML entities and normalises non-breaking spaces', function () {
    const all = chunks.map(c => c.text).join('\n')
    expect(all).to.not.match(/&(amp|nbsp|rsquo|lsquo|para|quot|lt|gt);/)
    expect(all).to.not.include('\u00a0')
    const [c] = byAnchor('tabular')
    expect(c.text).to.include('&') // "\begin{tabular}[pos]{cols} column 1 entry & column 2 entry"
  })

  it('carries source, title, breadcrumb and a deep-link URL', function () {
    const [c] = byAnchor('g_t_005cmultiput')
    expect(c.source).to.equal('latex2e')
    expect(c.title).to.equal('8.19.2 \\multiput')
    expect(c.breadcrumb).to.equal('Environments > picture > \\multiput')
    expect(c.url).to.equal(
      'https://tug.org/texinfohtml/latex2e.html#g_t_005cmultiput'
    )
    expect(c.text.split('\n')[0]).to.equal('# 8.19.2 \\multiput')
  })

  it('renders example blocks as fenced latex code with newlines preserved', function () {
    const [c] = byAnchor('g_t_005cmultiput')
    expect(c.text).to.include(
      '```latex\n\\multiput(x,y)(delta_x,delta_y){num-copies}{obj}\n```'
    )
    expect(c.text).to.include(
      '\\begin{picture}(10,10)\n  \\linethickness{0.05mm}\n  \\multiput(0,0)(1,0){10}{\\line(0,1){10}}'
    )
  })

  it('renders prose paragraphs with collapsed whitespace and inline code in backticks', function () {
    const [c] = byAnchor('g_t_005cmultiput')
    expect(c.text).to.include(
      'Copy obj a total of num-copies times, with an increment of delta_x,delta_y.'
    )
    expect(c.text).to.include('see also `\\graphpaper`')
  })

  it('renders definition lists as bold terms followed by their description', function () {
    const [c] = byAnchor('Output-files')
    expect(c.text).to.match(
      /\*\*`\.dvi`\*\*\nIf LaTeX is invoked with the system command `latex`/
    )
    expect(c.text).to.match(
      /\*\*`\.pdf`\*\*\nIf LaTeX is invoked via the system command `pdflatex`/
    )
  })

  it('renders multitables as markdown tables', function () {
    const [c] = byAnchor('Font-sizes')
    expect(c.text).to.include('| Command | `10pt` | `11pt` | `12pt` |')
    expect(c.text).to.include('| --- | --- | --- | --- |')
    expect(c.text).to.include('| `\\normalsize` (default) | 10 | 10.95 | 12 |')
  })

  it('never splits a node: one chunk per command/environment, however long', function () {
    // The manual is not continuous prose — each node documents one command or
    // environment, so a chunk is the whole node. Long nodes are embedded on
    // their head (the encoder truncates) but stored and returned in full.
    for (const anchor of ['picture', 'tabular']) {
      const parts = byAnchor(anchor)
      expect(parts, anchor).to.have.lengthOf(1)
      expect(parts[0].text.length, anchor).to.be.greaterThan(3000)
    }
    expect(chunks.every(c => c.part === undefined)).to.be.true
  })

  it('assigns unique, deterministic ids', function () {
    const ids = chunks.map(c => c.id)
    expect(new Set(ids).size).to.equal(ids.length)
    expect(chunkLatex2e(HTML).map(c => c.id)).to.deep.equal(ids)
    expect(byAnchor('g_t_005cmultiput')[0].id).to.equal(
      'latex2e:g_t_005cmultiput'
    )
  })

  it('accepts a custom baseUrl', function () {
    const [c] = chunkLatex2e(HTML, { baseUrl: 'https://example.org/l.html' })
    expect(c.url).to.match(/^https:\/\/example\.org\/l\.html#/)
  })
})
