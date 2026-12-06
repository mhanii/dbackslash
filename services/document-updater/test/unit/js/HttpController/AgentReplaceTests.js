const sinon = require('sinon')
const modulePath = '../../../../app/js/HttpController.js'
const SandboxedModule = require('sandboxed-module')
const Errors = require('../../../../app/js/Errors.js')

describe('HttpController.agentReplace', function () {
  beforeEach(function () {
    this.projectId = 'project-1'
    this.docId = 'doc-1'
    this.req = {
      params: { project_id: this.projectId, doc_id: this.docId },
      body: {
        old_text: 'target',
        new_text: 'replacement',
        user_id: 'user-1',
      },
    }

    this.res = {
      statusCode: 200,
      status: sinon.stub().callsFake(code => {
        this.res.statusCode = code
        return this.res
      }),
      json: sinon.stub(),
      sendStatus: sinon.stub(),
    }

    this.DocumentManager = {
      promises: {
        getDocWithLock: sinon.stub(),
        agentReplaceWithLock: sinon.stub().resolves({ status: 204 }),
      },
    }
    this.UpdateManager = {
      promises: {
        applyUpdate: sinon.stub().resolves(),
      },
    }

    this.HttpController = SandboxedModule.require(modulePath, {
      requires: {
        './DocumentManager': this.DocumentManager,
        './HistoryManager': { flushProjectChangesAsync: sinon.stub(), promises: { resyncProjectHistory: sinon.stub().resolves() } },
        './ProjectHistoryRedisManager': { promises: { queueOps: sinon.stub().resolves() } },
        './ProjectManager': {
          promises: {
            flushProjectWithLocks: sinon.stub().resolves(),
            flushAndDeleteProjectWithLocks: sinon.stub().resolves(),
            queueFlushAndDeleteProject: sinon.stub().resolves(),
            getProjectDocsAndFlushIfOld: sinon.stub(),
            updateProjectWithLocks: sinon.stub().resolves(),
          },
        },
        './DeleteQueueManager': {},
        './RedisManager': { DOC_OPS_TTL: 42 },
        './Metrics': { Timer: class Timer {} },
        './Errors': Errors,
        './Utils': { addTrackedDeletesToContent: sinon.stub().returnsArg(0) },
        './HistoryConversions': { toHistoryRanges: sinon.stub().returnsArg(0) },
        './UpdateManager': this.UpdateManager,
        '@overleaf/ranges-tracker': { generateIdSeed: sinon.stub().returns('seed') },
        '@overleaf/settings': { max_doc_length: 2 * 1024 * 1024 },
      },
    })
  })

  it('returns 204 without delegating when old_text === new_text', async function () {
    this.req.body.new_text = this.req.body.old_text // identical
    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())

    sinon.assert.calledWith(this.res.sendStatus, 204)
    sinon.assert.notCalled(this.DocumentManager.promises.agentReplaceWithLock)
  })

  it('delegates to agentReplaceWithLock and returns 204 on success', async function () {
    this.DocumentManager.promises.agentReplaceWithLock.resolves({ status: 204 })

    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())

    sinon.assert.calledWith(
      this.DocumentManager.promises.agentReplaceWithLock,
      this.projectId,
      this.docId,
      'target',
      'replacement',
      'user-1'
    )
    sinon.assert.calledWith(this.res.sendStatus, 204)
  })

  it('returns 404 when agentReplaceWithLock reports old_text not found', async function () {
    this.DocumentManager.promises.agentReplaceWithLock.resolves({
      status: 404,
      error: 'old_text not found',
    })

    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())

    sinon.assert.calledWith(this.res.status, 404)
    sinon.assert.calledWithMatch(this.res.json, { error: 'old_text not found' })
  })

  it('passes pos through to agentReplaceWithLock', async function () {
    this.req.body.pos = 42
    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())
    sinon.assert.calledWith(
      this.DocumentManager.promises.agentReplaceWithLock,
      this.projectId,
      this.docId,
      'target',
      'replacement',
      'user-1',
      42
    )
  })

  it('rejects a negative or non-integer pos with 400', async function () {
    this.req.body.pos = -1
    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())
    sinon.assert.calledWith(this.res.status, 400)
    sinon.assert.notCalled(this.DocumentManager.promises.agentReplaceWithLock)
  })

  it('accepts an empty old_text only with pos 0', async function () {
    this.req.body.old_text = ''
    await this.HttpController.agentReplace(this.req, this.res)
    sinon.assert.calledWith(this.res.status, 400)
    sinon.assert.notCalled(this.DocumentManager.promises.agentReplaceWithLock)
    this.req.body.pos = 0
    await this.HttpController.agentReplace(this.req, this.res)
    sinon.assert.calledOnce(this.DocumentManager.promises.agentReplaceWithLock)
  })

  it('returns 409 with the AMBIGUOUS_OLD_TEXT code', async function () {
    this.DocumentManager.promises.agentReplaceWithLock.resolves({
      status: 409,
      code: 'AMBIGUOUS_OLD_TEXT',
      error: 'old_text appears more than once',
    })
    await this.HttpController.agentReplace(this.req, this.res, sinon.stub())
    sinon.assert.calledWith(this.res.status, 409)
    sinon.assert.calledWithMatch(this.res.json, { code: 'AMBIGUOUS_OLD_TEXT' })
  })
})
