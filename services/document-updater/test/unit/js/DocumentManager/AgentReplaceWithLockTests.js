const sinon = require('sinon')
const { expect } = require('chai')
const SandboxedModule = require('sandboxed-module')
const modulePath = '../../../../app/js/DocumentManager.js'

describe('DocumentManager.agentReplaceWithLock', function () {
  beforeEach(function () {
    this.UpdateManager = {
      promises: {
        lockUpdatesAndDo: sinon.stub().callsFake((fn, ...args) => fn(...args)),
      },
    }
    this.DocumentManager = SandboxedModule.require(modulePath, {
      requires: {
        './RedisManager': { promises: {} },
        './ProjectHistoryRedisManager': { promises: {} },
        './PersistenceManager': { promises: {} },
        './HistoryManager': {},
        './Metrics': { Timer: class Timer {}, inc: sinon.stub() },
        './DiffCodec': {},
        './UpdateManager': this.UpdateManager,
        './HistoryOTUpdateManager': {},
        './RangesManager': {},
        './Errors': require('../../../../app/js/Errors'),
        '@overleaf/settings': {},
      },
    }).promises
    this.setContent = content => {
      this.DocumentManager.getDoc = sinon
        .stub()
        .resolves({ lines: content.split('\n'), version: 1 })
    }
    this.DocumentManager.agentReplace = sinon.stub().resolves({ status: 204 })
  })

  it('edits a unique occurrence at its position', async function () {
    this.setContent('alpha\nbeta\ngamma')
    const result = await this.DocumentManager.agentReplaceWithLock(
      'p',
      'd',
      'beta',
      'BETA',
      'u'
    )
    expect(result.status).to.equal(204)
    expect(this.DocumentManager.agentReplace.firstCall.args[5]).to.equal(6)
  })

  it('returns 409 AMBIGUOUS_OLD_TEXT for a duplicate without pos', async function () {
    this.setContent('x = 1\ny\nx = 1')
    const result = await this.DocumentManager.agentReplaceWithLock(
      'p',
      'd',
      'x = 1',
      'x = 2',
      'u'
    )
    expect(result).to.deep.include({ status: 409, code: 'AMBIGUOUS_OLD_TEXT' })
    sinon.assert.notCalled(this.DocumentManager.agentReplace)
  })

  it('uses pos to pick the second occurrence of a duplicate', async function () {
    this.setContent('x = 1\ny\nx = 1')
    const result = await this.DocumentManager.agentReplaceWithLock(
      'p',
      'd',
      'x = 1',
      'x = 2',
      'u',
      8
    )
    expect(result.status).to.equal(204)
    expect(this.DocumentManager.agentReplace.firstCall.args[5]).to.equal(8)
  })

  it('returns 404 when pos does not point at old_text', async function () {
    this.setContent('x = 1\ny\nx = 1')
    const result = await this.DocumentManager.agentReplaceWithLock(
      'p',
      'd',
      'x = 1',
      'x = 2',
      'u',
      3
    )
    expect(result.status).to.equal(404)
  })

  it('fills an empty document from an empty old_text at pos 0', async function () {
    this.setContent('')
    const result = await this.DocumentManager.agentReplaceWithLock('p', 'd', '', '@book{a}\n', 'u', 0)
    expect(result.status).to.equal(204)
    expect(this.DocumentManager.agentReplace.firstCall.args.slice(2, 6)).to.deep.equal(['', '@book{a}\n', 'u', 0])
  })

  it('refuses an empty old_text once the document has text (checked under the lock)', async function () {
    this.setContent('% added by a collaborator')
    const result = await this.DocumentManager.agentReplaceWithLock('p', 'd', '', '@book{a}\n', 'u', 0)
    expect(result).to.deep.include({ status: 409, code: 'DOC_NOT_EMPTY' })
    sinon.assert.notCalled(this.DocumentManager.agentReplace)
  })
})
