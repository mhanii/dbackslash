// @ts-check
import { expect } from 'chai'
import {
  TOOL_REGISTRY,
  getTool,
  listTools,
} from '../../../app/js/tools/registry.js'

const EXPECTED_TOOLS = [
  'list_files',
  'read_file',
  'create_file',
  'edit_file',
  'delete_file',
  'move_file',
  'get_outline',
  'check_syntax',
  'compile_and_check',
  'get_pdf_page',
  'list_skills',
  'read_skill',
  'grep',
  'ask_question',
  'search_docs',
  'pdf_facts',
  'list_anchors',
  'request_scope',
  'mark_done',
]

describe('tools/registry', function () {
  describe('TOOL_REGISTRY', function () {
    it('contains exactly the expected tools', function () {
      expect(Object.keys(TOOL_REGISTRY).sort()).to.deep.equal(
        [...EXPECTED_TOOLS].sort()
      )
    })

    it('each entry has description, usagePrompt, inputSchema, and execute', function () {
      for (const name of EXPECTED_TOOLS) {
        const def = TOOL_REGISTRY[name]
        expect(def, `${name}.description`).to.have.property('description').that.is.a('string').and.is.not.empty
        expect(def, `${name}.usagePrompt`).to.have.property('usagePrompt').that.is.a('string').and.is.not.empty
        expect(def, `${name}.inputSchema`).to.have.property('inputSchema')
        expect(def.inputSchema, `${name}.inputSchema._def`).to.have.property('_def')
        expect(def.execute, `${name}.execute`).to.be.a('function')
      }
    })

    it('inputSchema is a Zod object that successfully parses an empty object for tools with all-optional inputs', function () {
      // list_files and list_skills have no inputs; others have only optional inputs
      const allOptional = ['list_files', 'list_skills', 'check_syntax', 'compile_and_check']
      for (const name of allOptional) {
        const result = TOOL_REGISTRY[name].inputSchema.safeParse({})
        expect(result.success, `${name} should accept {}`).to.be.true
      }
    })

    it('inputSchema rejects missing required fields for tools with required inputs', function () {
      // read_file requires `path`; edit_file requires path/oldText/newText; read_skill requires `name`
      expect(TOOL_REGISTRY.read_file.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.edit_file.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.move_file.inputSchema.safeParse({ oldPath: 'a' }).success).to.be.false
      expect(TOOL_REGISTRY.read_skill.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.grep.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.ask_question.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.search_docs.inputSchema.safeParse({}).success).to.be.false
      expect(TOOL_REGISTRY.search_docs.inputSchema.safeParse({ query: 'x' }).success).to.be.true
    })
  })

  describe('getTool', function () {
    it('returns the registered tool by name', function () {
      const def = getTool('list_files')
      expect(def).to.equal(TOOL_REGISTRY.list_files)
    })

    it('returns undefined for unknown tool names', function () {
      expect(getTool('does_not_exist')).to.be.undefined
    })
  })

  describe('listTools', function () {
    it('returns all registered tool names', function () {
      expect(listTools()).to.have.lengthOf(EXPECTED_TOOLS.length)
      expect(listTools().sort()).to.deep.equal([...EXPECTED_TOOLS].sort())
    })
  })
})
