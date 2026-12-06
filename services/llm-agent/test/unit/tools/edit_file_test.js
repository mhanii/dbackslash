// @ts-check
import { expect } from 'chai'
import { editFile } from '../../../app/js/tools/edit_file.js'
import { fakeResponse, makeCtx, stubFetch, restoreFetch } from './helpers.js'
import { emptyScope, grantRegion } from '../../../app/js/tools/scope.js'

describe('editFile', function () {
  afterEach(restoreFetch)

  it('returns "Change applied." on success', async function () {
    stubFetch(async () => fakeResponse(204))
    const result = await editFile(
      { path: 'main.tex', oldText: 'hello', newText: 'world' },
      makeCtx()
    )
    expect(result).to.equal('Change applied.')
  })

  it('returns not-found string on 404', async function () {
    stubFetch(async () => fakeResponse(404))
    const result = await editFile(
      { path: 'main.tex', oldText: 'missing text', newText: 'replacement' },
      makeCtx()
    )
    expect(result).to.include('not found')
    expect(result).to.include('main.tex')
  })

  it('returns disambiguation string on 409', async function () {
    stubFetch(async () =>
      fakeResponse(409, {
        error: 'old_text matched multiple locations',
        code: 'AMBIGUOUS_OLD_TEXT',
      })
    )
    const result = await editFile(
      { path: 'main.tex', oldText: 'repeated', newText: 'replacement' },
      makeCtx()
    )
    expect(result).to.include('multiple times')
  })

  it('returns error string on other HTTP error', async function () {
    stubFetch(async () => fakeResponse(500))
    const result = await editFile(
      { path: 'main.tex', oldText: 'x', newText: 'y' },
      makeCtx()
    )
    expect(result).to.include('500')
  })

  it('posts to agent-replace with correct body', async function () {
    let capturedUrl, capturedBody
    stubFetch(async (url, opts) => {
      capturedUrl = url
      capturedBody = JSON.parse(opts.body)
      return fakeResponse(204)
    })
    await editFile(
      { path: 'main.tex', oldText: 'old', newText: 'new' },
      makeCtx()
    )
    expect(capturedUrl).to.include('/project/proj123/doc/doc111/agent-replace')
    expect(capturedBody).to.deep.equal({
      old_text: 'old',
      new_text: 'new',
      user_id: 'user123',
    })
  })

  it('returns an error string (not throw) for unknown path', async function () {
    let called = false
    stubFetch(async () => { called = true; return fakeResponse(204) })
    const result = await editFile(
      { path: 'ghost.tex', oldText: 'x', newText: 'y' },
      makeCtx()
    )
    expect(result).to.be.a('string')
    expect(result).to.include('ghost.tex')
    expect(result).to.include('list_files')
    expect(called).to.be.false
  })

  it('writes the first text of an empty file in scope at position 0', async function () {
    const sent = []
    stubFetch(async (url, opts) => {
      if (String(url).includes('agent-replace')) {
        sent.push(JSON.parse(opts.body))
        return fakeResponse(204, null)
      }
      return fakeResponse(200, { lines: [''] })
    })
    const ctx = /** @type {any} */ (makeCtx())
    ctx.scope = emptyScope()
    grantRegion(ctx.scope, 'main.tex', '', 'file')
    expect(await editFile({ path: 'main.tex', oldText: '', newText: 'Hello' }, ctx)).to.equal('Change applied.')
    expect(sent[0]).to.include({ old_text: '', new_text: 'Hello', pos: 0 })
    restoreFetch()
  })

  it('accepts an edit that quotes unchanged text around an empty region, sending only the change', async function () {
    const doc = '\\documentclass{article}\n\\begin{document}\n\\end{document}'
    const sent = []
    stubFetch(async (url, opts) => {
      if (String(url).includes('agent-replace')) {
        sent.push(JSON.parse(opts.body))
        return fakeResponse(204, null)
      }
      return fakeResponse(200, { lines: doc.split('\n') })
    })
    const ctx = /** @type {any} */ (makeCtx())
    ctx.scope = emptyScope()
    grantRegion(ctx.scope, 'main.tex', doc, 'body')
    const res = await editFile({ path: 'main.tex', oldText: '\\begin{document}\n\\end{document}', newText: '\\begin{document}\n\\section{A}\n\\end{document}' }, ctx)
    expect(res).to.equal('Change applied.')
    const after = doc.slice(0, sent[0].pos) + sent[0].new_text + doc.slice(sent[0].pos + sent[0].old_text.length)
    expect(after).to.equal('\\documentclass{article}\n\\begin{document}\n\\section{A}\n\\end{document}')
    expect(sent[0].old_text).to.equal('\n')
    // touching \\documentclass is still out of scope
    expect(await editFile({ path: 'main.tex', oldText: '\\documentclass{article}', newText: '\\documentclass{book}' }, ctx)).to.include('Out of scope')
    restoreFetch()
  })
})
