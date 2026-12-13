// @ts-check
import { expect } from 'chai'
import { whenAllowed } from '../../../app/js/planner/checks.js'
import { contentOf, Draft } from '../../../app/js/planner/draft.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from '../tools/helpers.js'

/** A project with one document; `onEdit` runs while an edit is sent. */
function project(doc, { onEdit = () => {}, create = () => fakeResponse(200, { path: 'part.tex', docId: 'p' }) } = {}) {
  const server = { doc }
  stubFetch(async (url, opts) => {
    if (String(url).endsWith('create-file')) return create()
    if (!String(url).endsWith('agent-replace')) return fakeResponse(200, { lines: server.doc.split('\n') })
    const { old_text: old, new_text: text, pos } = JSON.parse(opts.body)
    server.doc = server.doc.slice(0, pos) + text + server.doc.slice(pos + old.length)
    onEdit()
    return fakeResponse(204)
  })
  const ctx = /** @type {any} */ (makeCtx())
  ctx.context.files = [{ path: 'main.tex', docId: 'd' }]
  return { server, draft: new Draft(ctx, [{ path: 'main.tex', docId: 'd', content: doc }]) }
}

describe('planner/draft', function () {
  afterEach(restoreFetch)

  it('saves later what changed while it was saving', async function () {
    let meanwhile = () => {}
    const { server, draft } = project('one', { onEdit: () => meanwhile() })
    const [segment] = draft.segments
    meanwhile = () => {
      segment.text = 'three'
      meanwhile = () => {}
    }
    segment.text = 'two'
    await draft.save()
    expect(server.doc).to.equal('two')
    await draft.save()
    expect(server.doc).to.equal('three')
  })

  it('loads no file that could not be created', async function () {
    const { server, draft } = project('text\n', { create: () => fakeResponse(500, {}) })
    draft.cut(draft.files[0], [{ id: 'load:w1', from: 5, to: 5 }])
    draft.addFile('part.tex', 'w1')
    for (const s of draft.segments) if (s.id) s.text = s.id === 'w1' ? 'Part.' : '\\input{part}\n'
    expect(await draft.save()).to.have.lengthOf(1)
    expect(server.doc).to.equal('text\n')
    expect(contentOf(draft.files[0])).to.include('\\input{part}')
  })

  it('stops waiting for a compile when the run is cancelled', async function () {
    const run = new AbortController()
    const waiting = whenAllowed(async () => ({ status: 'too-recently-compiled' }), run.signal)
    run.abort()
    expect((await waiting.catch(err => err)).name).to.equal('AbortError')
  })
})
