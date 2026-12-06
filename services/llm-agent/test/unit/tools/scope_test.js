// @ts-check
import { expect } from 'chai'
import {
  applyEditToRegions,
  emptyScope,
  grantRegion,
  locateEdit,
  scopeAfterFileOp,
  scopeGuard,
  syncRegions,
} from '../../../app/js/tools/scope.js'
import { editFile } from '../../../app/js/tools/edit_file.js'
import { requestScope } from '../../../app/js/tools/request_scope.js'
import { fakeResponse, makeCtx, restoreFetch, stubFetch } from './helpers.js'

const DOC = 'P1 alpha.\n\nP2 alpha.\n\nP3 beta.\n\nP4 alpha.\n'

describe('tools/scope', function () {
  afterEach(restoreFetch)

  it('locates an edit only inside allowed regions', function () {
    const scope = emptyScope()
    grantRegion(scope, 'main.tex', DOC, 'par:4')
    expect(locateEdit(scope, 'main.tex', DOC, 'alpha')).to.deep.equal({
      ok: true,
      pos: DOC.lastIndexOf('alpha'),
    })
    expect(locateEdit(scope, 'main.tex', DOC, 'beta')).to.deep.include({ reason: 'out_of_scope' })
    expect(locateEdit(scope, 'main.tex', DOC, 'gamma')).to.deep.include({ reason: 'not_found' })
  })

  it('reports ambiguity only among allowed occurrences', function () {
    const scope = emptyScope()
    grantRegion(scope, 'main.tex', DOC, 'par:1')
    grantRegion(scope, 'main.tex', DOC, 'par:2')
    expect(locateEdit(scope, 'main.tex', DOC, 'alpha')).to.deep.include({ reason: 'ambiguous' })
  })

  it('rejects an edit spanning two non-contiguous regions', function () {
    const scope = emptyScope()
    grantRegion(scope, 'main.tex', DOC, 'par:1')
    grantRegion(scope, 'main.tex', DOC, 'par:3')
    const span = DOC.slice(0, DOC.indexOf('P3 beta.') + 8)
    expect(locateEdit(scope, 'main.tex', DOC, span)).to.deep.include({ reason: 'out_of_scope' })
  })

  it('shifts later regions and grows the edited one (end-to-start safe)', function () {
    const scope = emptyScope()
    const r1 = grantRegion(scope, 'main.tex', DOC, 'par:1')
    const r4 = grantRegion(scope, 'main.tex', DOC, 'par:4')
    applyEditToRegions(scope, 'main.tex', DOC, 0, 'P1 alpha.', 'P1 alpha, longer.')
    const after = DOC.replace('P1 alpha.', 'P1 alpha, longer.')
    expect(after.slice(r1?.from, r1?.to)).to.equal('P1 alpha, longer.')
    expect(after.slice(r4?.from, r4?.to)).to.equal('P4 alpha.')
  })

  it('re-locates a region moved by someone else, drops it if gone', function () {
    const scope = emptyScope()
    grantRegion(scope, 'main.tex', DOC, 'par:4')
    syncRegions(scope, 'main.tex', 'Inserted by a human.\n\n' + DOC)
    expect(scope.regions).to.have.lengthOf(1)
    syncRegions(scope, 'main.tex', 'nothing left')
    expect(scope.regions).to.have.lengthOf(0)
  })

  it('guards file-level writes', async function () {
    const ctx = makeCtx()
    // @ts-ignore
    ctx.scope = emptyScope()
    expect(await scopeGuard('create_file', { path: 'x.tex' }, ctx)).to.include('Out of scope')
    ctx.scope.newFiles.push('x.tex')
    expect(await scopeGuard('create_file', { path: 'x.tex' }, ctx)).to.equal(null)
    expect(await scopeGuard('delete_file', { path: 'main.tex' }, ctx)).to.include('Out of scope')
    expect(await scopeGuard('read_file', { path: 'main.tex' }, ctx)).to.equal(null)
  })

  describe('edit_file in a scoped run', function () {
    it('sends the in-scope position and updates the regions', async function () {
      let content = DOC
      let sent
      stubFetch(async (url, init) => {
        if (String(url).endsWith('/peek')) return fakeResponse(200, { lines: content.split('\n') })
        sent = JSON.parse(init.body)
        content = content.slice(0, sent.pos) + sent.new_text + content.slice(sent.pos + sent.old_text.length)
        return fakeResponse(204)
      })
      const ctx = makeCtx()
      // @ts-ignore
      ctx.scope = emptyScope()
      grantRegion(ctx.scope, 'main.tex', DOC, 'par:4')
      const out = await editFile({ path: 'main.tex', oldText: 'alpha', newText: 'ALPHA' }, ctx)
      expect(out).to.equal('Change applied.')
      expect(sent.pos).to.equal(DOC.lastIndexOf('alpha'))
      expect(content).to.equal('P1 alpha.\n\nP2 alpha.\n\nP3 beta.\n\nP4 ALPHA.\n')
      expect(ctx.scope.regions[0].text).to.equal('P4 ALPHA.')
    })

    it('rejects out-of-scope text without calling agent-replace', async function () {
      let posted = false
      stubFetch(async url => {
        if (String(url).endsWith('/peek')) return fakeResponse(200, { lines: DOC.split('\n') })
        posted = true
        return fakeResponse(204)
      })
      const ctx = makeCtx()
      // @ts-ignore
      ctx.scope = emptyScope()
      grantRegion(ctx.scope, 'main.tex', DOC, 'par:4')
      const out = await editFile({ path: 'main.tex', oldText: 'beta', newText: 'x' }, ctx)
      expect(out).to.include('Out of scope')
      expect(out).to.include('par:4')
      expect(posted).to.equal(false)
      expect(ctx.scope.outOfScopeRejections).to.equal(1)
    })
  })

  describe('request_scope', function () {
    it('grants the anchor when the arbiter approves and logs it', async function () {
      stubFetch(async () => fakeResponse(200, { lines: DOC.split('\n') }))
      const ctx = makeCtx()
      // @ts-ignore
      ctx.scope = emptyScope()
      ctx.scope.arbiter = async () => ({ approved: true, note: 'needed' })
      const out = await requestScope({ path: 'main.tex', anchor: 'par:3', reason: 'label' }, ctx)
      expect(out).to.include('Approved')
      expect(ctx.scope.regions[0].text).to.equal('P3 beta.')
      expect(ctx.scope.log).to.have.lengthOf(1)
    })

    it('denies without an arbiter and grants nothing', async function () {
      const ctx = makeCtx()
      // @ts-ignore
      ctx.scope = emptyScope()
      const out = await requestScope({ path: 'main.tex', anchor: 'par:3', reason: 'x' }, ctx)
      expect(out).to.include('denied')
      expect(ctx.scope.regions).to.have.lengthOf(0)
      expect(ctx.scope.log[0].approved).to.equal(false)
    })
  })

  it('rejects an empty edit target instead of looping forever', function () {
    const scope = emptyScope()
    grantRegion(scope, 'main.tex', DOC, 'file')
    expect(locateEdit(scope, 'main.tex', DOC, '')).to.deep.equal({ ok: false, reason: 'not_found' })
  })

  it('keeps edit access to a created or moved file', function () {
    const scope = emptyScope()
    scope.newFiles.push('a.tex')
    scopeAfterFileOp(scope, { op: 'create', path: 'a.tex', content: 'New.' })
    expect(locateEdit(scope, 'a.tex', 'New.', 'New.')).to.deep.equal({ ok: true, pos: 0 })
    scopeAfterFileOp(scope, { op: 'move', oldPath: 'a.tex', newPath: 'b.tex' })
    expect(locateEdit(scope, 'b.tex', 'New.', 'New.')).to.deep.equal({ ok: true, pos: 0 })
    expect(scope.newFiles).to.deep.equal(['b.tex'])
  })

  it('grows an empty region over the first text written into it, so later edits stay in scope', function () {
    const scope = emptyScope()
    scope.regions.push({ path: 'new.tex', anchor: 'file', from: 0, to: 0, text: '' })
    applyEditToRegions(scope, 'new.tex', '', 0, '', 'Hello world.')
    expect(scope.regions[0]).to.include({ from: 0, to: 12, text: 'Hello world.' })
    expect(locateEdit(scope, 'new.tex', 'Hello world.', 'world')).to.deep.equal({ ok: true, pos: 6 })
  })
})
