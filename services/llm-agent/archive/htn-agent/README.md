# htn-agent (archived)

The HTN plan worked through by the agent loop instead of one write call: a
to-do list with one objective per order. Each objective has its own edit
regions and tools, and `mark_done` runs its checks before moving on.

Nothing here is loaded or tested. The last commit where it runs is
`5941581340` (agent `bench-htn-agent`). What it did, its score and why it was
archived: `doc/htn-llm-research.md`, section 7.

- `agenda.js`: the to-do list and its checks. Built on the old `planner/orders.js`.
- `scope.js`, `request_scope.js`, `mark_done.js`: plan-scoped editing, the
  tool to ask for more, and the tool to finish an objective.
- `*.txt`: the prompts of the agent and of its tools.
