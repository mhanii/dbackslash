// @ts-check
import { expect } from 'chai'
import { compileAndCheck } from '../../../app/js/tools/compile_and_check.js'
import { fakeResponse, makeCtx, stubFetch, restoreFetch } from './helpers.js'

const EMPTY_OK = {
  success: true,
  status: 'success',
  errors: [],
  warnings: [],
  typesetting: [],
  pageCount: 0,
}

describe('compileAndCheck', function () {
  afterEach(restoreFetch)

  it('passes the structured success payload through unchanged', async function () {
    stubFetch(async () => fakeResponse(200, { ...EMPTY_OK, pageCount: 4 }))
    const result = await compileAndCheck({}, makeCtx())
    expect(result).to.deep.equal({ ...EMPTY_OK, pageCount: 4 })
  })

  it('passes the structured failure payload through unchanged', async function () {
    const failure = {
      success: false,
      status: 'failure',
      errors: [
        {
          level: 'error',
          file: './main.tex',
          line: 5,
          message: 'Undefined control sequence.',
          ruleId: 'hint_undefined_control_sequence',
        },
      ],
      warnings: [],
      typesetting: [],
      pageCount: null,
    }
    stubFetch(async () => fakeResponse(200, failure))
    const result = await compileAndCheck({}, makeCtx())
    expect(result).to.deep.equal(failure)
  })

  it("adds TeX's own reason to a fatal stop", async function () {
    const stop = { level: 'error', file: 'main.tex', line: null, message: 'Emergency stop.', content: '<*> main.tex\n\n*** (job aborted, no legal \\end found)\n' }
    stubFetch(async () => fakeResponse(200, { success: false, status: 'failure', errors: [stop], warnings: [], typesetting: [], pageCount: null }))
    const out = await compileAndCheck({}, makeCtx())
    expect(out.errors[0].message).to.equal('Emergency stop. (job aborted, no legal \\end found)')
  })

  it('explains a failure without errors (no pages of output)', async function () {
    stubFetch(async () => fakeResponse(200, { success: false, status: 'failure', errors: [], warnings: [], typesetting: [], pageCount: null }))
    const result = await compileAndCheck({}, makeCtx())
    expect(result.hint).to.include('no PDF').and.include('empty body')
  })

  it('returns {success: false, status: "too-recently-compiled"} without throwing', async function () {
    stubFetch(async () =>
      fakeResponse(200, {
        ...EMPTY_OK,
        success: false,
        status: 'too-recently-compiled',
      })
    )
    const result = await compileAndCheck({}, makeCtx())
    expect(result.success).to.be.false
    expect(result.status).to.equal('too-recently-compiled')
  })

  it('returns empty entries with HTTP error status when fetch fails', async function () {
    stubFetch(async () => fakeResponse(500))
    const result = await compileAndCheck({}, makeCtx())
    expect(result.success).to.be.false
    expect(result.status).to.include('500')
    expect(result.errors).to.deep.equal([])
    expect(result.warnings).to.deep.equal([])
    expect(result.typesetting).to.deep.equal([])
    expect(result.pageCount).to.be.null
  })

  it('returns "file not found" without calling fetch when path is unknown', async function () {
    let called = false
    stubFetch(async () => {
      called = true
      return fakeResponse(200, EMPTY_OK)
    })
    const result = await compileAndCheck({ path: 'nope.tex' }, makeCtx())
    expect(called).to.be.false
    expect(result.success).to.be.false
    expect(result.status).to.include('file not found')
    expect(result.errors).to.deep.equal([])
    expect(result.warnings).to.deep.equal([])
    expect(result.typesetting).to.deep.equal([])
  })

  it('posts to compile endpoint with Basic auth and userId', async function () {
    let capturedUrl, capturedHeaders, capturedBody
    stubFetch(async (url, opts) => {
      capturedUrl = url
      capturedHeaders = opts.headers
      capturedBody = JSON.parse(opts.body)
      return fakeResponse(200, EMPTY_OK)
    })
    await compileAndCheck({}, makeCtx())
    expect(capturedUrl).to.include('/internal/project/proj123/agent/compile')
    expect(capturedHeaders.Authorization).to.match(/^Basic /)
    expect(capturedBody).to.deep.equal({ userId: 'user123' })
  })
})
