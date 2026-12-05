# HTN planning + LLM inside LLatex (research line)

Research context for adding hierarchical (HTN) planning to the dBackSlash agent,
within the ISG group (Universidad de Granada) and the NesySeq project
(PID2022-142976OB-I00). Grant director: Juan Fernández-Olivares. Written
2026-12-05 so the background does not have to be re-researched.

## 1. The group's HTN + LLM work

**A Roadmap to Guide the Integration of LLMs in Hierarchical Planning**
(Puerta-Merino, Núñez-Molina, Mesejo, Fernández-Olivares; arXiv 2501.08068, v2 Nov 2025)
- Taxonomy with two axes:
  - **Planning-process role:** Problem Definition (translation / generation);
    Plan Elaboration (LLM alone as planner, LLM inside a graph search for node
    expansion, heuristics or pruning, or external Planning Guidance);
    Post-Processing (translate the plan / explain the plan).
  - **Improvement strategy:** Knowledge Enhancement (fine-tuning, prompting,
    CoT, feedback, memory) and Multiple Calls (decomposition, revision).
- Benchmark proposed: the IPC-2023 total-order HTN track.
- Baseline: Llama-3.1-Nemotron-70B as a standalone planner on 15 domains
  (614 problems): 31% feasible plans, 4% correct, 3% feasible decompositions,
  0 correct decompositions. PANDA (PandaDealer) IPC score 0.80.
- Announced future work: improvement strategies; extend the taxonomy to plan
  monitoring and exception handling.
- Code: github.com/Corkiray/HTN-LLM

**Towards a General Framework for HTN Modeling with LLMs (L2HP)**
(same authors; arXiv 2511.18165; LM4Plan + HPlan workshops @ ICAPS)
- Extends L2P to HTN: Markdown template → LLM → Python classes →
  PDDL/HPDL/HDDL → planner (ARIES via Unified Planning).
- PlanBench (2270 instances), Gemini 2.0 Flash:

  | mode | parsed | valid syntax | solvable |
  |---|---|---|---|
  | PDDL | 33% | 20% | 18% |
  | HDDL | 40% | **1.3%** | **0.75%** |

- Gaps they admit: no check of semantic faithfulness (no HTN ground truth);
  no repair from validator errors yet (listed as future work, along with CoT,
  ToT, best-of-k and structured output).
- Code: github.com/Corkiray/L2HP

**Juan Fernández-Olivares's earlier line:**
- temporal HTN (HPDL, SIADEX)
- BPMN and clinical guidelines translated into HTN domains (JABBAH, KER paper with Castillo et al.)
- activity recognition (ICAPS 2019)
- multi-level abstraction (HPlan 2025)

**Nearby work to position against:**
- ChatHTN: the LLM supplies a decomposition only when no method applies; provably sound (NeuS 2025, arXiv 2505.11814).
- Online HTN method learning from LLM decompositions: Xu and Muñoz-Avila (arXiv 2511.12901).
- ChatHTN+ curriculum (arXiv 2610.34677).
- LLM-generated heuristics for HTN (NeurIPS 2026, arXiv 2605.07707). This makes "LLM as heuristic" crowded.

## 2. What LLatex already establishes

- **Grant thesis** (`doc/memoria/memoria.tex`): reliability comes from coupling the model with a symbolic component that judges its actions.
- **OP2a** (`doc/op2a-results.md`): compiler feedback (bench-react/refine/multi) cuts residual LaTeX errors to ~0 (p<0.001, Holm-corrected). Self-critique and CoT are null or dominated. Tools without verification are worse.
- **What is left is semantic.** On Hard, the compiler arms compile clean but drop spec items: Calibri, the footnote on page 2, top placement, alternation logic, citation style. bench-multi (split into files) gets 100% compile but the lowest judge score.
- **Measurement limits:**
  - TeXpert is near ceiling.
  - Judge noise SD is 3.65 (minimum detectable effect 1.62 at n=40).
  - errorCount is ~0 for compiler arms.
  - Gains must show on requirement coverage, scope safety, tokens or latency.
- **Runtime:** `AgentManager.run()` is a single flat loop. Before this work there was no plan, todo or subagent mechanism, and tools were built once per run.
- **Traces:** benchmark rows keep tool names only; full arguments are in Mongo `agentRuns`.
- **Skills:** `skills/` (TikZ/pgfplots) already behaves like a method library.
- **Open grant gaps an HTN fills:**
  - ToT was deferred ("requiere una orquestación de búsqueda").
  - OP3 "corregir sus planes" has no plan object.
  - OP3 has no learning from feedback.

## 3. Directions considered

1. **Action plan + verifier repair.** A fixed HDDL domain for LaTeX authoring. The LLM writes the problem and chooses methods (not the domain, which fails at 1.3% in L2HP). The HTN verifier checks structure and the compiler checks each executed step.
2. **Requirement tree.** The request becomes a tree whose leaves are symbolic checks (source, compile log, PDF). Failing leaves feed back like compile errors: "compiler feedback for semantics".
3. **Methods mined from traces** into reusable methods next to `skills/`.
4. **Style guide (normativa) → HTN** of required structure plus checks. This is JABBAH for documents and the market's top pending feature.
5. **Monitoring and local repair.** Typed failures (edit 404/409, compile errors, budget, a rejected tracked change) trigger re-planning of only the failed subtask.

Bonus: HTN method choice as a structured replacement for the deferred ToT.

## 4. Decisions (2026-12-05)

Build three pieces, in this order:
1. **Plan-scoped tools** (Hani's idea). The plan decides the tool grant and the allowed edit regions per step; the LLM only fills in content.
   - Regions are anchors (`preamble`, `sec:N`, `sec:N/p:M`, `env:table:K`) resolved from fresh content at call time, so line drift is impossible.
   - Edits within a file go end-to-start.
   - Non-contiguous regions mean separate edits, and nothing in between may change unless asked.
2. **Requirement tree with hard leaves only.** Anything not checkable is not a leaf; it stays an instruction. The vocabulary stays tiny: it is a test suite, not a re-encoding of the document.
3. **HTN glue.** An HDDL domain plus a small JS total-order decomposer, with PANDA used offline only to validate the domain.
   - Methods carry implied regions, e.g. `set-font` needs the preamble for fontspec.
   - When the executor needs to touch something outside its scope it tells the planner ("paragraph 3 must change because…"), and the planner replans.
   - Expansions are logged as a scope-creep metric.

**Evaluation:** TeXpert Hard only (n=40), the e2e scripts, and practical scoped-edit examples. Metrics: errorCount, requirement-leaf pass rate, judge, tokens, latency, cost, out-of-scope edits.

## 5. Critique to design around

- **Open-ended requests** ("add more detail"): the planner contributes scope and safety (where to edit, what must not change, still compiles, refs resolve), not prose quality. Length is never a quality proxy, because it can be padded.
- **Conflicts:** most apparent conflicts are scoped and satisfiable (Calibri in p1, Times in p2). A true conflict is the same property, an overlapping scope and a different value. The more specific scope wins; at equal specificity the agent asks. Infeasible requests (a system font under pdflatex) become a question or an engine switch with confirmation. `pdffonts` is document-wide, so per-region font checks need span-level PDF extraction.
- **Implied regions:** packages (preamble), `.bib` entries, new files and labels. The HTN methods compute them, which is the main reason to use an HTN and not a plain rule.
- **A wrong scope must not trap the agent:** `request_scope` goes to the planner, and the count is reported.
- **Fixed during this work:** document-updater `agent-replace` used to edit the *first* occurrence of `old_text` silently. A duplicate outside the allowed scope could be edited instead.
- **TeXpert is write-from-scratch,** so scoped editing needs its own practical edit scenarios.

## 6. Results

### Phase A: how much real usage would scoping and checks cover? (2026-12-05)

**Setup:**
- Script: `services/llm-agent/app/js/scripts/qualitative/scope.mjs`, prompts in `prompts.mjs`.
- Data: 146 user requests in the 18 non-developer conversations of the production export (`doc/llatex_export`, untracked).
- Judge: deepseek-v4-flash at t=0, the same model as the OP4b coding.
- Per-request output: `doc/llatex_export/analysis/scope_check.jsonl` (untracked, contains user text).

| scope of the request | n | share |
|---|---|---|
| named regions (a section, slide, figure, table, selection) | 95 | 65% |
| whole document / global config | 26 | 18% |
| unspecified location | 5 | 3% |
| not an edit (question, thanks) | 20 | 14% |

**Of the 126 edit requests:**
- 95% have at least one checkable requirement.
- 87% have one that goes beyond "it compiles".
- 61% are *fully* checkable (no quality-only part).
- 15% target two or more regions.

The 337 checkable requirements split into 146 source, 100 compile-log and 91 PDF (mostly layout: positions, overflow, stacking on Beamer slides).

**Reading:**
- Most real requests name where to edit, so plan-scoped tools apply to the bulk of usage.
- Most requests carry requirements a program can verify.
- PDF layout checks (overflow, placement) matter more in real use than in TeXpert.

**Caveats:**
- These are LLM labels, not human-validated. Spot checks of 10 looked right.
- "Compiles" is counted as a requirement almost everywhere.
- Small sample (18 users' conversations, much of it Beamer slides).

### Phase B: plan-scoped tools, practical edits (2026-12-05)

**Setup:**
- Script: `scripts/e2e-scoped-edits.mjs`.
- A seeded 4-section paper with a table, a quotation and a bibliography.
- Four edit requests, each with gold regions:
  - two non-contiguous paragraphs
  - booktabs (table + implied preamble)
  - a typo that also occurs in a quotation that must stay
  - a citation + a new bibitem
- deepseek-v4-flash, t=0, 3 repetitions, `default` vs `scoped`.

| agent | runs | no collateral edits | all hard checks | mean input tokens | mean LLM steps |
|---|---|---|---|---|---|
| default | 12 | 12 | 12 | 29.9k | 5.7 |
| scoped | 12 | 12 | 12 | 27.6k | 4.6 |

**Reading:**
- On these requests the unscoped agent already edits surgically, so scoping shows no safety difference.
- Scoping saves about 8% input tokens and one LLM step on average, net of the planner call. Wall-clock latency is the same (about 9.5 s).
- No `request_scope` call was needed: the scoper found the implied preamble/bibliography regions itself.
- These scenarios are too easy to separate the arms. Harder cases still to add:
  - long documents
  - vague region references ("the part about X")
  - requests that tempt a whole-section rewrite
  - weaker models

**Side fix with its own effect:** document-updater no longer edits the first of several identical matches silently (409 `AMBIGUOUS_OLD_TEXT`). This protects the unscoped agent too, e.g. in the typo scenario.
