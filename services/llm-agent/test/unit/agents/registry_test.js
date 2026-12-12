// @ts-check
import { expect } from 'chai'
import {
  AGENT_REGISTRY,
  getAgent,
  listAgents,
  defaultAgent,
} from '../../../app/js/agents/registry.js'
import { TOOL_REGISTRY } from '../../../app/js/tools/registry.js'

describe('agents/registry', function () {
  describe('AGENT_REGISTRY', function () {
    it('contains default, readonly, and bench agents', function () {
      expect(Object.keys(AGENT_REGISTRY).sort()).to.deep.equal([
        'bench-base',
        'bench-cot',
        'bench-htn',
        'bench-htn-auto',
        'bench-htn-solo',
        'bench-multi',
        'bench-pdf',
        'bench-rag',
        'bench-rag-refine',
        'bench-react',
        'bench-refine',
        'bench-selfcritique',
        'default',
        'htn',
        'readonly',
      ])
    })

    it('every agent has the required AgentInfo fields', function () {
      for (const [name, agent] of Object.entries(AGENT_REGISTRY)) {
        expect(agent.name, `${name}.name`).to.equal(name)
        expect(agent.description, `${name}.description`).to.be.a('string').and.not.empty
        expect(agent.systemPrompt, `${name}.systemPrompt`).to.be.a('string').and.not.empty
        expect(agent.allowedTools, `${name}.allowedTools`).to.be.an('array').and.not.empty
      }
    })

    it('every allowedTool exists in TOOL_REGISTRY', function () {
      for (const [name, agent] of Object.entries(AGENT_REGISTRY)) {
        for (const toolName of [...agent.allowedTools, ...(agent.plannerTools ?? []), ...(agent.writerTools ?? [])]) {
          expect(TOOL_REGISTRY, `${name} references unknown tool ${toolName}`)
            .to.have.property(toolName)
        }
      }
    })

    it('default agent has access to all editing and inspection tools', function () {
      expect(AGENT_REGISTRY.default.allowedTools).to.have.lengthOf(15)
    })

    it('readonly agent excludes all mutation tools', function () {
      const mutationTools = ['create_file', 'edit_file', 'delete_file', 'move_file']
      for (const t of mutationTools) {
        expect(AGENT_REGISTRY.readonly.allowedTools).to.not.include(t)
      }
    })

    it('planners only read, and the benchmark one has no user to ask', function () {
      for (const name of ['htn', 'bench-htn']) {
        expect(AGENT_REGISTRY[name].plannerTools).to.include('read_file').and.not.include('edit_file')
      }
      expect(AGENT_REGISTRY['bench-htn'].plannerTools).to.not.include('ask_question')
    })

    it('htn writers, not the planner, learn how to write LaTeX; the benchmark has neither', function () {
      const learn = ['list_skills', 'read_skill', 'search_docs']
      expect(AGENT_REGISTRY.htn.writerTools).to.include.members(learn)
      // the one placeholder image is the benchmark's: the app's writers are never told of one
      expect([AGENT_REGISTRY.htn.image, AGENT_REGISTRY['bench-htn'].image]).to.deep.equal([undefined, 'example-image'])
      for (const t of learn) {
        for (const tools of [AGENT_REGISTRY.htn.plannerTools, AGENT_REGISTRY['bench-htn'].plannerTools, AGENT_REGISTRY['bench-htn'].writerTools]) expect(tools).to.not.include(t)
      }
    })

    it('readonly agent retains read/inspection, skills, search, and interaction tools', function () {
      const readonlyTools = [
        'list_files',
        'read_file',
        'grep',
        'get_outline',
        'check_syntax',
        'compile_and_check',
        'get_pdf_page',
        'pdf_facts',
        'list_skills',
        'read_skill',
        'ask_question',
        'search_docs',
      ]
      expect(AGENT_REGISTRY.readonly.allowedTools.sort()).to.deep.equal(
        [...readonlyTools].sort()
      )
    })

    it('agent system prompts come from on-disk files (loaded once at import)', function () {
      // sanity check that the prompt loader actually read something file-shaped
      expect(AGENT_REGISTRY.default.systemPrompt).to.match(/LaTeX/)
      expect(AGENT_REGISTRY.readonly.systemPrompt).to.match(/read-only/i)
    })

    it('every system prompt ends with a "## Your tools" section listing exactly the allowed tools', function () {
      for (const [name, agent] of Object.entries(AGENT_REGISTRY)) {
        expect(agent.systemPrompt, `${name} has tools section`).to.include('## Your tools')
        for (const toolName of agent.allowedTools) {
          expect(
            agent.systemPrompt,
            `${name} lists allowed tool ${toolName}`
          ).to.include(`\`${toolName}\``)
        }
        const disallowed = Object.keys(TOOL_REGISTRY).filter(
          t => !agent.allowedTools.includes(t)
        )
        const toolsSection = agent.systemPrompt.split('## Your tools')[1]
        for (const toolName of disallowed) {
          expect(
            toolsSection,
            `${name} must not list disallowed tool ${toolName}`
          ).to.not.include(`\`${toolName}\``)
        }
      }
    })
  })

  describe('bench agents', function () {
    const singleFileAgents = [
      'bench-base',
      'bench-cot',
      'bench-selfcritique',
      'bench-react',
      'bench-refine',
      'bench-rag',
      'bench-rag-refine',
    ]

    it('every bench agent shares the same maxSteps budget', function () {
      // maxSteps is a budget, not a technique. Differing caps confound the
      // comparison: the most step-hungry arm gets truncated while the cheapest
      // never reaches its cap.
      const caps = new Set(
        Object.entries(AGENT_REGISTRY)
          .filter(([name]) => name.startsWith('bench-'))
          .map(([, agent]) => agent.maxSteps)
      )
      expect([...caps]).to.have.lengthOf(1)
    })

    it('every bench agent pins temperature to 0', function () {
      // The benchmark compares reasoning techniques. Leaving temperature at the
      // provider default makes runs non-reproducible and confounds the
      // comparison — the same task then passes or fails between identical runs.
      for (const [name, agent] of Object.entries(AGENT_REGISTRY)) {
        if (!name.startsWith('bench-')) continue
        expect(agent.temperature, `${name}.temperature`).to.equal(0)
      }
    })

    it('single-file bench agents cannot create, delete, or move files', function () {
      for (const name of singleFileAgents) {
        for (const t of ['create_file', 'delete_file', 'move_file']) {
          expect(
            AGENT_REGISTRY[name].allowedTools,
            `${name} must not allow ${t}`
          ).to.not.include(t)
        }
      }
    })

    it('bench-multi can create, delete, and move files', function () {
      for (const t of ['create_file', 'delete_file', 'move_file']) {
        expect(AGENT_REGISTRY['bench-multi'].allowedTools).to.include(t)
      }
    })

    it('only feedback-loop bench agents get the compiler', function () {
      const withCompiler = ['bench-react', 'bench-refine', 'bench-multi']
      const withoutCompiler = ['bench-base', 'bench-cot', 'bench-selfcritique']
      for (const name of withCompiler) {
        expect(
          AGENT_REGISTRY[name].allowedTools,
          `${name} needs compile_and_check`
        ).to.include('compile_and_check')
      }
      for (const name of withoutCompiler) {
        expect(
          AGENT_REGISTRY[name].allowedTools,
          `${name} must not have compile_and_check`
        ).to.not.include('compile_and_check')
      }
    })

    it('no bench agent can ask the user questions or use skills', function () {
      const benchAgents = [...singleFileAgents, 'bench-multi']
      for (const name of benchAgents) {
        for (const t of ['ask_question', 'list_skills', 'read_skill']) {
          expect(
            AGENT_REGISTRY[name].allowedTools,
            `${name} must not allow ${t}`
          ).to.not.include(t)
        }
      }
    })

    it('only the OP2b rag arms get search_docs', function () {
      for (const [name, agent] of Object.entries(AGENT_REGISTRY)) {
        if (!name.startsWith('bench-')) continue
        const expected = name.startsWith('bench-rag')
        expect(
          agent.allowedTools.includes('search_docs'),
          `${name} search_docs`
        ).to.equal(expected)
      }
    })

    it('bench-rag is bench-base plus search_docs; bench-rag-refine is bench-refine plus search_docs', function () {
      const base = AGENT_REGISTRY['bench-base'].allowedTools
      const refine = AGENT_REGISTRY['bench-refine'].allowedTools
      expect([...AGENT_REGISTRY['bench-rag'].allowedTools].sort()).to.deep.equal(
        [...base, 'search_docs'].sort()
      )
      expect(
        [...AGENT_REGISTRY['bench-rag-refine'].allowedTools].sort()
      ).to.deep.equal([...refine, 'search_docs'].sort())
      expect(AGENT_REGISTRY['bench-rag'].systemPrompt).to.include('search_docs')
      expect(AGENT_REGISTRY['bench-rag-refine'].systemPrompt).to.include(
        'compile_and_check'
      )
    })
  })

  describe('getAgent', function () {
    it('returns the registered agent by name', function () {
      expect(getAgent('default')).to.equal(AGENT_REGISTRY.default)
      expect(getAgent('readonly')).to.equal(AGENT_REGISTRY.readonly)
    })

    it('returns undefined for unknown agent names', function () {
      expect(getAgent('nope')).to.be.undefined
    })
  })

  describe('listAgents', function () {
    it('returns all registered agents', function () {
      const list = listAgents()
      expect(list).to.have.lengthOf(Object.keys(AGENT_REGISTRY).length)
      expect(list.map(a => a.name).sort()).to.deep.equal(
        Object.keys(AGENT_REGISTRY).sort()
      )
    })
  })

  describe('defaultAgent', function () {
    it('returns the default agent', function () {
      expect(defaultAgent()).to.equal(AGENT_REGISTRY.default)
    })
  })
})
