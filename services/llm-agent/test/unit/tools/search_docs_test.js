// @ts-check
import { expect } from 'chai'
import { createSearchDocs } from '../../../app/js/tools/search_docs.js'
import { CTX } from './helpers.js'

const HITS = [
  {
    id: 'g_t_005cmultiput:0',
    text: '# 8.19.2 \\multiput\n\nSynopsis:\n\n```latex\n\\multiput(x,y)(dx,dy){n}{obj}\n```',
    metadata: {
      title: '8.19.2 \\multiput',
      breadcrumb: 'Environments > picture > \\multiput',
      url: 'https://tug.org/texinfohtml/latex2e.html#g_t_005cmultiput',
    },
    score: 0.91,
  },
  {
    id: 'g_t_005cput:0',
    text: '# 8.19.1 \\put\n\nPlace obj at (x,y).',
    metadata: {
      title: '8.19.1 \\put',
      breadcrumb: 'Environments > picture > \\put',
      url: 'https://tug.org/texinfohtml/latex2e.html#g_t_005cput',
    },
    score: 0.7,
  },
]

/** Build the tool with recording fakes for the embedding + vector store. */
function build({ hits = HITS, queryError } = {}) {
  const calls = { embed: [], query: [] }
  const searchDocs = createSearchDocs({
    embedQuery: async text => {
      calls.embed.push(text)
      return [0.1, 0.2, 0.3]
    },
    queryChunks: async (embedding, k) => {
      calls.query.push({ embedding, k })
      if (queryError) throw queryError
      return hits.slice(0, k)
    },
  })
  return { searchDocs, calls }
}

describe('searchDocs', function () {
  it('embeds the query and returns the top hits as markdown with title, link and text', async function () {
    const { searchDocs, calls } = build()
    const result = await searchDocs(
      { query: 'repeat an object in a picture' },
      CTX
    )
    expect(calls.embed).to.deep.equal(['repeat an object in a picture'])
    expect(calls.query[0].embedding).to.deep.equal([0.1, 0.2, 0.3])
    expect(result).to.be.a('string')
    expect(result).to.include('## 1. 8.19.2 \\multiput')
    expect(result).to.include('Environments > picture > \\multiput')
    expect(result).to.include(
      'https://tug.org/texinfohtml/latex2e.html#g_t_005cmultiput'
    )
    expect(result).to.include('\\multiput(x,y)(dx,dy){n}{obj}')
    expect(result).to.include('## 2. 8.19.1 \\put')
    // ranked by the store's order, hit 1 before hit 2
    expect(result.indexOf('## 1.')).to.be.lessThan(result.indexOf('## 2.'))
  })

  it('does not repeat the heading line already present in the chunk text', async function () {
    const { searchDocs } = build()
    const result = await searchDocs({ query: 'q' }, CTX)
    expect(result.match(/8\.19\.2 \\multiput/g)).to.have.lengthOf(1)
  })

  it('requests 5 results by default', async function () {
    const { searchDocs, calls } = build()
    await searchDocs({ query: 'q' }, CTX)
    expect(calls.query[0].k).to.equal(5)
  })

  it('honours maxResults and clamps it to 1..10', async function () {
    const { searchDocs, calls } = build()
    await searchDocs({ query: 'q', maxResults: 2 }, CTX)
    await searchDocs({ query: 'q', maxResults: 50 }, CTX)
    await searchDocs({ query: 'q', maxResults: 0 }, CTX)
    expect(calls.query.map(c => c.k)).to.deep.equal([2, 10, 1])
  })

  it('returns an error string for an empty query without touching the store', async function () {
    const { searchDocs, calls } = build()
    const result = await searchDocs({ query: '   ' }, CTX)
    expect(result).to.include('non-empty')
    expect(calls.embed).to.have.lengthOf(0)
    expect(calls.query).to.have.lengthOf(0)
  })

  it('reports when nothing matched', async function () {
    const { searchDocs } = build({ hits: [] })
    const result = await searchDocs({ query: 'zzz' }, CTX)
    expect(result).to.include('No documentation matched')
  })

  it('returns an error string (does not throw) when the vector store is unreachable', async function () {
    const { searchDocs } = build({
      queryError: new Error('fetch failed: ECONNREFUSED'),
    })
    const result = await searchDocs({ query: 'q' }, CTX)
    expect(result).to.be.a('string')
    expect(result).to.include('unavailable')
    expect(result).to.include('index-docs')
    expect(result).to.include('ECONNREFUSED')
  })
})
