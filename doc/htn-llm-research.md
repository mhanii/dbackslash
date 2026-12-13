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

### Phase C: requirement checks inside the agent loop (2026-12-05)

The `req`/`htn` loop modes attached symbolic checks to the free agent loop: when the agent stopped, failing checks came back as feedback. On the e2e comparison (`scripts/e2e-compare.mjs`) this cost 3–4× more calls, latency and money than the free agent, for the same output. One "add details" run ran 25 calls chasing a check it could not see precisely.

**Diagnosis: a context handoff problem, not a planning problem.**
- The scoper and the requirement extractor were separate calls that never saw the document text.
- The executor got region names without their text, and no intent per region, so it explored again (`read_file`, `grep`, `list_anchors`).
- Every tool output stays in the loop's context, so input grows with each step.
- Check feedback said *what* failed but not *which region* it belonged to.
- The executor saw a paraphrase of a check ("mentions the state vector"), not the check itself (literal `"state vector"`).

### Work orders and HTN decomposition (2026-12-05)

The answer to Phase C: one planner call that sees the whole project and writes **work orders** (region, intent, checks), then one executor call that writes every region. First measured on edits of existing documents, deepseek-v4-flash, t=0, 2 repetitions (code before the simplification below):

| scenario | `default` (free loop) | `htn` |
|---|---|---|
| 6 exact changes (9 gold checks) | 5–7 calls, ~35k input, 9/9 | 2 calls, ~3.1k input, 9/9 |
| "improve how it looks" | 9–10 calls, rewrote 43–51% of lines | 2 calls, rewrote 14–17% |
| "add details to Methods" | 5–9 calls | 2 calls |
| 4 scoped-edit scenarios ×2 | 8/8 clean, avg 30.7k input, $0.0029, 9.1 s | 8/8 clean, avg 2.5k input, $0.0013, 6.9 s |

### One planner (2026-12-06)

The planner had grown to five modes, with features that enforced constructs through checks, and rules for the cases where those checks contradicted each other or what compiles. It is now one pipeline (`services/llm-agent/app/js/planner/`; `index.js` gives the reading order):

1. **Plan** (`plan.js`): the planner starts from a map of the project, reads what it needs with tools, and submits orders, features and tasks (one LLM call on the whole project until 2026-12-07, see below). Code checks the plan against the project and decomposes the tasks over `latex.hddl` (`htn.js`, total-order, SHOP-style). A plan that does not fit goes back with the reason; when the planner reaches neither a plan nor an answer in 15 calls, the agent loop takes over. The LLM never writes HDDL: L2HP found it valid in 1.3% of cases.
2. **Actions in code** (`execute.js`): packages, class options, bibliography entries, renames with their references, removals. They run before the executor, so it sees their result.
3. **Write** (one LLM call): the project with the ordered regions marked, the orders, how to build their features, and the checks. The reply is the new text of each region.
4. **Check** (`checks.js`), then repair: the same call with the failures listed, at most twice. The best draft is kept, and a repair that makes it worse is undone.

Decisions that keep it small:
- **Features are data and only advise** (`features.js`). What the planner reads (`is`) is separate from what the executor reads (`how`). They add no checks, so two features cannot contradict each other. A combination that needs its own construct is one more slot, e.g. `rowAndColumnColors`. `features: n` in the registry, or `--features N` in the benchmark, gives the planner the first n of 50.
- **Checks are on outcomes.** Always: it compiles, nothing new is 10pt or more too wide, references resolve. Plus the facts of the request that the planner lists.
- **Edits happen on a draft in memory** (`draft.js`) and are saved as tracked changes. Text a collaborator changed meanwhile is not overwritten.

**TeXpert Hard**, n=40, deepseek-v4-flash, t=0, one run each:

| run | mean | no PDF | tokens per task |
|---|---|---|---|
| **one planner, 50 features** (run as 10 + 30 tasks) | **9.325** | 0 | 31.6k |
| before, hybrid, 50 features | 9.225 | 0 | 33.9k |
| before, htn, 50 features, placement rules | 9.125 | 0 | 29.9k |
| before, htn, 8 features | 8.95 | 0 | 26.3k |
| before, htn, 50 features | 8.925 | 1 | 32.9k |

**Reading:** the score held with about 6,000 fewer lines. Differences of 0.1–0.2 are within the noise of single runs, so this does not show the new version is better.

**Limits:**
- Features are ordered by their use on TeXpert, and part of their advice was written after TeXpert failures, so part of the score may be specific to it.
- Edits of an existing document were measured again on this version (`e2e-scoped-edits.mjs`, 4 scenarios × 3): 12/12 clean, all checks, 4.5k input tokens, 4.3 s. They caught a lost `\bibitem` key that TeXpert cannot show.

**The planner says what, the features say how (2026-12-06).** In F094789B (7) the planner dictated grey boxes and plain text as captions, against the figure feature's `how`, which it does not read. Now a feature's `is` carries the facts the planner decides with, the intent names no construct the request does not name, and the executor follows `how` when the two disagree. (The fact used here, that TeX Live ships example images, left the features on 2026-12-10: writers invented names such as `example-image-d`. Only `bench-htn` now tells its planner and writers of one image, `example-image`; the app's models are told of none.)

| tasks | before | after |
|---|---|---|
| the six that scored 7 or 8 | 7.67 | 9.17 and 9.0 (two runs) |
| the first batch of 10 | 9.7 | 9.6 (37.3k tokens per task, before 29.9k) |

The six were picked because they scored low, so part of their gain is regression to the mean. F094789B now uses real images in both runs and scores 8; in one of them its captions are still plain text.

**The planner reads the project itself (2026-12-07).** The whole project in the prompt does not scale: above 60k characters the planner saw only anchors. Now it gets a map (files, sections, line numbers) and the read-only tools, for projects of any size.
- `view.js` remembers what it was shown. Code rejects an order for a region whose text it has not read completely.
- Reads come from the draft, so ids and line numbers hold when a collaborator edits meanwhile.
- The plan is a `submit_plan` call and a rejection is its result. Plain text is an answer to the user, so questions need no plan.
- Since 2026-12-10 `submit_plan` is a strict tool: its JSON Schema (`planWire`) has every field required and no object with free keys, and DeepSeek's beta endpoint makes the call fit it. Checks have one exact schema per kind; features are a known kind with {name, value} slots; `fromWire` turns it into the plan the code reads. Before, a plan could be rejected for its shape (an empty `bibEntries` list) or lose a check's params silently (a check written flat). The 12 edit scenarios: no plan rejected, 33.7k input tokens on average (35.0k before); the schema adds about 1k tokens to each planner call. The LLM writes JSON, never HDDL: L2HP found generated HDDL valid in 1.3% of cases.

Scoped edits, 4 scenarios × 3, deepseek-v4-flash: 12/12 clean, all checks, 16.4k input tokens, $0.0021, 6.7 s (before: 4.6k, $0.0015, 6.4 s in one repetition; `default`: 31.4k, $0.0029, 7.6 s). The increase is fixed, not per page: each planner call carries about 7k tokens of prompt, features and tool descriptions, and there is at least one more call. The first version was clean in 21 of 24 runs: it named the `links` feature for a plain citation, which loaded hyperref. The planner is now told to name no feature for an effect the user did not ask for. TeXpert was not run on this version.

**More tasks in the domain (2026-12-07).** Work the LLM did with a full rewrite, or could not place, is now a task:
- `after:<id>` is an empty place to insert at, so adding text no longer means retyping the paragraph next to it.
- `add-part` writes a new file and loads it in the document. `add-entry` sets up a bibliography when there is none.
- `fix-errors` and `fit` name no region: `diagnose.js` compiles the project and finds them in the log. A method of `latex.hddl` then decides who acts: code for a missing package or what it can scale, a writer for the rest.
- A compile that web refuses because it came too soon after another one is repeated; it says nothing about the document.

TeXpert Hard, the first 10 tasks, one run each: 9.2, against 9.4 without these tasks and 9.3 before the planner had tools. Ten tasks cannot separate differences of that size. They are new documents, so they do not use the new tasks; `e2e-scoped-edits.mjs` has scenarios that do.

**Writers at the same time, and the HTN as the controller (2026-12-07).** One call that writes every region does not scale, and the HTN was decomposed once, before the writing: its effects were assumed. A simulated student (21 requests, a thesis of 67 pages) showed what that misses: two paragraphs that had to stay were swapped and a third was overwritten, and every check passed.

The loop (`execute.js`):
1. The network is decomposed into actions, on the facts as they are.
2. Code does its actions. Each writer writes its regions as soon as the text it needs is there. An order's `deps` are the ordering constraints of the network.
3. One compile, for all writers. Then every effect is tested on the project and the PDF.
4. Back to 1. A task whose facts hold has a method without subtasks, so the new decomposition is exactly what is missing, and code methods (load a package, repair an error, scale an image, a table or a drawing) come before a writer. At most two fixes by writers; the best draft is kept.

**Code repairs a compile error before a writer gets it** (`latex/repairs.js`, `m-fix-repair`). All repairs the errors allow are made together; the next compile tells whether they helped, and if not they are undone and a writer gets the error. `\captionof` in a cell of a `longtable` fails in every form a writer can give it, so the line it needs is added when the text is written, as packages are (`missingSetup` in `latex/ops.js`).
- Why: in 352 runs, compile errors took 83 rounds of a writer, 18% of all output tokens, 52 s each.
- Of 68 of those rounds, this code solves 27 (38% of their tokens), 11 of them before any compile fails. The repairs were learnt from them. On 119 failing documents of other tasks, most of them of arms without a planner, it solves 35 (29%).
- Same failing draft, repaired both ways (22 pairs of 12 tasks, 2026-12-13, flash judge, two scores each): code 9.73, the writer 9.68 (+0.05 ± 0.08), for 0 against 18k output tokens.
- Searching does not pay here. Trying the repairs one by one, with the compiler as the test and going back, solved 37 of the 119 where all at once solved 38, and needed a second try once: an error has one repair that fits, not a choice.
5. What no method solves, or belongs to no region (a page count, an error elsewhere), goes to the planner. It may make three plans, and answers the user last, from the result.

**What does not fit is code's work first.** In a recorded run a table was 19pt too wide. Two rewrites by the LLM left it at 15pt: it narrowed the columns until one word no longer fitted its own. The log tells the two cases apart, because a box that is too wide as a whole is reported at its first or last line, and a cell at its row. Up to 100pt, code scales the box to the text width (`adjustbox`); beyond that it would be too small to read. The rest goes to a writer with the cause and what helps (`howToFit`), and the planner gets the same text if the writer fails. A table, a drawing or a cell may stick out 3pt, other text 10pt.

| fact of a region | true when |
|---|---|
| `changed` | it is not as it was, spaces aside |
| `kept` | the text the order names in `keep` is in it word for word, and no long paragraph was copied over another one |
| `deleted` | the text the order names in `delete` is nowhere: not moved either |
| `meets-checks` | the checks of the order hold, and its references exist |
| `current` | no order whose new text it builds on (`deps`) is rewritten for what that text says (`changed`, `kept`, `deleted`, `meets-checks`); a fix for an error or a width leaves it as it is |
| `compiles`, `fits` | the log has no error in it, and nothing too big for the page |

Effects of code actions are tested too (a package that a rewritten preamble lost is loaded again). Facts are only what code can test: whether prose is good stays with the planner.

Writers (`writer.js`) are agents with the registry's `writerTools` (`read_file`, `grep`, `get_outline`; in the app also skills and `search_docs`) and, after the first compile, `pdf_facts` on that shared compile.
- A new file is loaded by code at the place the plan chose, once it is written, and writers are told so in their system prompt (unless their order says to load it). An action of code is done only if its effects do not hold yet: a writer that loads a new part anyway is not doubled (FC3CAD6C).
- What no region explains (the PDF, a preamble no order has) goes to the order that wrote the most lines, and does not make the orders that build on it out of date. A box too wide outside every region (text code wrote) goes to the planner: no writer can reach it.
- A writer that comes back gets a region again only if code changed it since its answer.
- They see their regions whole, 3,000 characters on each side, the preamble, and what the region needs or refers to. The rest they look up.
- They change only their own regions. A region that comes back goes to the same writer, in the same conversation.
- Reading a region that someone else is writing waits for it. In a circle of reads, the writer whose region comes first goes on with the old text, marked as such (`turns.js`).
- A writer's next turn has its earlier answers, not the reasoning that led to them. Sending the reasoning again took one writer's second turn from 3k to 57k input tokens.
- The user's words come first. In one task the plan turned "a caption in bold" into a bold label with upright text, and the writer followed it. The planner may add nothing and narrow no item, and a writer follows the request where the intent says less.

**The HDDL checked with another planner (2026-12-09).** The network of every plan is written as an HDDL problem (`writeProblem`), read back, and the actions come from decomposing that problem (`solve` in `htn.js`); each problem is recorded in the run (step `planner.hddl`). The problems of the 12 edit scenarios (the recorded plans of a live run, on fresh projects) were solved with pandaPI (parser, grounder and engine, built from GitHub in a Docker image of Ubuntu 24.04). The parser and grounder accept `latex.hddl` and all 12 problems. All 12 plans have the same actions, in the same order, as `htn.js`. In a fix round in which w1 fails a check and w3 builds on it, both write w1 and w3 and leave w2 alone. Without a fix, pandaPI may put independent writes in another order than `htn.js`, which is total-order: both are allowed by the network.

```dockerfile
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y g++ make cmake bison flex git ca-certificates zlib1g-dev gengetopt python3 unzip wget patch
WORKDIR /panda
RUN git clone --depth 1 https://github.com/panda-planner-dev/pandaPIparser.git && make -C pandaPIparser -j8 && cp pandaPIparser/pandaPIparser /usr/local/bin/
RUN git clone --depth 1 --recursive https://github.com/panda-planner-dev/pandaPIgrounder.git && cd pandaPIgrounder/cpddl && make boruvka opts bliss lpsolve && make -j8 && cd ../src && make -j8 && cp ../pandaPIgrounder /usr/local/bin/
RUN git clone --depth 1 https://github.com/panda-planner-dev/pandaPIengine.git && mkdir pandaPIengine/build && cd pandaPIengine/build && cmake ../src && make -j8 && cp pandaPIengine /usr/local/bin/
```

Per problem: `pandaPIparser latex.hddl problem.hddl p.htn && pandaPIgrounder -q p.htn p.sas && pandaPIengine p.sas`.

**TeXpert Hard on the loop (2026-12-07 and 2026-12-09)**, n=40, deepseek-v4-flash, t=0, one run each:

| run | mean | compiled | input tokens per task | output | time | agent cost, 40 tasks |
|---|---|---|---|---|---|---|
| planner before the loop | 9.325 | 40 | 5.7k | 25.8k | 102 s | |
| the loop, 2026-12-07 | 9.225 | 40 | 89.5k | 30.5k | 140 s | $1.59 |
| the loop, earlier reasoning not sent again, the user's words first, `current` | 9.25 | 40 | 56.1k | 24.5k | 129 s | $1.17 (38 tasks) |
| fd175dead3: the file list in every prompt, column widths, labels drawn on lines, the cache | 9.275 | 40 | 42.8k | 23.4k | 109 s | $1.15 |
| 5198cb5319: actions only for unmet effects, failures with no region to a writer, tools from the registry, one benchmark image | 9.25 | 40 | 50.4k | 31.6k | 154 s | $1.53 |

- In the last run, two tasks stopped at an API error ("Failed to process successful response"), in the planner's second call and in a writer's first turn, which the change does not touch. Run again, they scored 9 and 8; the mean counts these runs.
- On the 38 others: 9.18 before, 9.29 after (paired difference +0.1, standard error 0.2). 14 tasks needed a fix, against 20.
- 7981DE93 went from 6 to 10 and A6F96BAB from 7 to 9 (the caption in bold). Single runs, so these are examples, not proof.
- One verdict of 2026-12-07 had no score, and the parser read "2" from "2x1 grid". It now asks the judge again; that document scored 10.
- 5198cb5319 against fd175dead3, paired over the 40 tasks: −0.025 (standard error 0.21), so no change in score. FC3CAD6C went from 6 to 10 (the double load). The input rose by 18%, almost all of it in four tasks, whose causes are fixed after that commit: a check the planner wrote flat lost its params and could never pass (71DF7898, 151k), a writer's note about a package opened the door to two more plans (6BC0E705, 215k), a check counted only `table` environments (5670A521, 108k), and a request to fit an empty document was rejected (1D3ECE2D).

**Measured before:**
- Parallel writers without this loop (commit `4bec84b592`), TeXpert Hard: the LLM account ran out of balance during the run. The 20 tasks that were judged average 9.45, against 9.55 for the planner before it on the same 20. It is not a full score.
- The 12 edit scenarios of `e2e-scoped-edits.mjs` on the loop: 12/12 clean with every check on 2026-12-09 (41k input tokens on average) and since (35.6k on e966796573, 36.6k on 5198cb5319, which gives the app's writers skills and `search_docs`).
- On fd175dead3, FC3CAD6C fell from 10 to 6: the body writer loaded the new files itself, and code loaded them again. Since 5198cb5319 code skips an action whose effects already hold, and writers are told that code loads new files; FC3CAD6C scored 10 again.

### Lean htn: the arms compared (2026-12-12 and 2026-12-13)

TeXpert Hard, n=40, judge `deepseek-v4-flash`, t=0. "Paired" is the mean difference over the 40 tasks with its standard error. Arms are defined in [agents.md](./agents.md).

| Arm | Runs | Mean score | Input tokens/task | Output tokens/task | Mean s |
|---|---|---|---|---|---|
| `bench-htn-solo`: htn code, no planner LLM, one writer for the file | 3 | 9.45 | ~6k | ~16k | ~70 |
| `bench-htn`: with the planner LLM | 1 | 9.275 | 34k | 31k | 146 |
| `bench-refine`: free agent, draft-compile-fix | 1 | 9.675 | 359k | 21k | 108 |
| `bench-pdf`: `bench-refine` plus `pdf_facts` (8 tasks only) | 1 | 8.50 (bench-refine on the same 8: 9.875) | 1,200k | 30k | 161 |

Reading, with the number of runs in mind:
- **Solo against `bench-htn`** on new documents: paired +0.175 ± 0.18 (3 solo runs against 1 `bench-htn` run), so no difference is shown. Solo costs about 1/6 of the input tokens and half the time. Where `bench-htn` loses a task, the planner often reinterpreted the request ("a section" became exactly one) and the writer worked from that.
- **Solo against `bench-refine`**: paired -0.225 ± 0.10 (solo pooled over its 3 runs). `bench-refine` has one run, and its 9.675 includes its own luck. Solo uses about 1/60 of its input tokens.
- **The decomposer does no search**: see the objections in section 7.
- **What earns the score** is the deterministic layer: code actions chosen by facts (packages, class options, bibliography, scaling), compile and fit checks, and repair messages that are true. Bugs found and fixed meanwhile: TeX's reason for a fatal stop was dropped; a writer cut off at its token limit was told its region was unchanged and redrafted from scratch (now it is told, and goes on from its reasoning); `twoside` was missing for even-page headers (now added by code like a package); a run's record outgrew Mongo's 16 MB (prompts now kept apart, see [types-and-schemas.md](./types-and-schemas.md)).
- **Knowledge chosen for the request is the only kind that helped.** All 75 feature-advice lines given to the one writer scored 9.225 and made it check constructs nobody asked for. `pdf_facts` given to a free agent made it chase layout (3x the tokens, one run out of steps; 8 tasks, one run).
- **Edits of an existing document** (the 12 scenarios of `scripts/e2e-scoped-edits.mjs`, a seeded paper), one run per arm as far as the record shows: `bench-htn` 12/12 checks, no text outside the request changed, 21k input tokens, 15 s. `bench-htn-solo` 10/12, 3k, 10 s: it cannot put sections in files of their own, and once changed text outside the request. Falling back to the planner when the cheap attempt fails does not work, because nothing fails when the writer ignores "each in its own file".
- **So the method is chosen on the project**, as an HTN method precondition (`bench-htn-auto`): a document with no text yet gets one writer and code; any other document the planner. On new documents its numbers are those of solo; on the edit scenarios, 12/12 and clean. A new document too long for one answer goes to the planner.

Tried and dropped (2026-12-12):
- A review turn for the writer of a new document: 9.33 against 9.44 (9 tasks, 1 run each), +5k input.
- Planner, the 10 hardest `bench-htn` tasks, 1 run each: control 9.1, free intent 8.9, free intent without features 9.0. No difference shown. In the edit scenarios, without features the planner loaded TikZ libraries as package options, which does not compile, and code put that line back after the writer had fixed it.
- Kept: writers grouped by dependency, about 10 pages each; an answer with status 200 that cannot be read is asked again once.

Where the points go (2026-12-13; judge cost only):
- One writer, 3 runs: 66 points lost in 120 judgements. 15 of them came from two bugs fixed since (a writer cut off twice; `twoside` missing).
- "Code that compiles and has no effect": 2 in 363 saved documents. Not worth a checker.
- The loss is in the documents, not the judge. The 35 documents below 10, judged again: 9 -> 9.29 (n=24), 8 -> 8.33 (n=6), 7 -> 7.5 (n=2), 6 -> 5.5 (n=2), 5 -> 7 (n=1). The 23 documents that had a 10 averaged 9.70 when judged again, so a 10 is not always solid.
- The faults named are mostly the request's own words not done ("calculates the average" typed in, "every cell" without header cells, captions "within a minipage" with a subfigure, "timestamp" with only a date). A few are the judge asking for what the request does not say.
- 37 of 40 tasks have a 10 in one of 3 runs, so the writer can do it and does not always. Picking the best of 3 by the judge would give 9.925, but that uses the judge and is no method.
- Surface features of a document (distinct commands, request words, length, references, comments, output tokens) do not pick the better of two saved documents: 719 pairs from 13 runs, 0.49 to 0.63, where 0.5 is a coin.
- An LLM can pick (2026-12-13, 1 run, 40 tasks, about $0.24). `deepseek-v4-flash` was shown the request and the 3 saved one-writer documents that compiled, without scores, reference or the judge's prompt. The documents it picked average 9.875, against 9.54 for a random one of those that compiled (all documents of the 3 runs: 9.45). Where the scores differ (26 tasks) it took a top one 24 times, against 16 by chance. The picks were made without the scores, so the mean is not biased by them. The picker and the judge are the same model and may share its taste, and this is one run. Writing every document three times is no product: this is a diagnosis, not a design.

## 7. What the HTN and the HDDL do, and what is publishable (2026-12-10)

**What they are.** `planner/latex.hddl` is a total-order HDDL domain of 9 tasks, 30 methods, 15 actions and 22 predicates. Its predicates are facts about the project (a package is loaded, a part is loaded, a key is in the bibliography) and about each region of the plan (`changed`, `kept`, `deleted`, `meets-checks`, `current`, `compiles`, `fits`). Code decides them, from the source, the compile log, the PDF and SyncTeX (`checks.js`); no LLM judges a fact.

**Who writes what.** The planner LLM never writes HDDL, which L2HP found valid in 1.3% of cases. It submits a typed plan: orders (a region, an intent, checks), features and tasks. Code turns it into a task network (`fitPlan`): code tasks first, then per order `edit`, `fix-error`, `fit-region`, ordered by the orders' `deps`. `htn.js` decomposes it, SHOP-style, on the facts as they are. One action, `write`, is done by an LLM writer; the other eleven by code.

**The loop is the point.** After the actions, the project is compiled once and every fact is tested again. Each task has a method without subtasks for when its facts hold, so decomposing the same network again yields exactly what is still missing: code first (load a package, scale a box), a writer for the rest, the planner for what no method solves. The effects of an LLM's action are tested, never assumed, and a failure is repaired by the method that fits it. Since 2026-12-10 an action whose effects already hold is not done, so a writer that did code's work is not undone or doubled.

**Checked from outside.** The networks of 12 recorded plans, written as HDDL problems (`writeProblem`), are accepted and solved by pandaPI with the same actions as `htn.js` (section 6).

**What is new, against the work in section 1.**
- The roadmap (arXiv 2501.08068) lists plan monitoring and exception handling as future work; this is a working case of it, in a real editor, with the LLM as the executor of primitive actions and the planner's predicates grounded in a compiler and a PDF.
- L2HP generates domains and fails on validity; here the domain is fixed and the LLM fills a typed plan that code compiles into a network, so every plan is valid by construction, and invalid ones are rejected with the reason.
- ChatHTN asks the LLM for a decomposition when no method applies; here the LLM never decomposes, and what no method solves goes back to the planner LLM as a new plan.

**What a reviewer will object to.**
- The domain is small and hand-written, and its methods are exclusive in practice: 1215 of 1216 compound tasks in 107 recorded problems had exactly one applicable method, and nothing backtracked (section 6, lean htn). It can be read as a rule system written in HDDL. Its value is routing work between code and the LLM by facts about the project.
- On TeXpert Hard the loop is not better than the planner before it (9.25–9.28 against 9.325, single runs; two runs of one arm differ by an SD of 3.65 per task, pro judge). Later arms: section 6, lean htn.
- One model (deepseek-v4-flash), one to three runs per arm, an LLM judge.
- The edit scenarios that show scope safety are 12, written by us.

**Publishable as it is:** a workshop paper (ICAPS HPlan, LM4Plan or KEPS) on the HTN as execution monitor for LLM actions, grounded by a compiler, with the real-usage numbers of Phase A (95% of real edit requests have a checkable requirement) and the edit results.

**What a main-track or applications paper needs:**
1. Ablations on the same tasks, several runs each. Done in part (section 6, lean htn): no planner LLM, and the free agent loop with one run. Not done: no re-decomposition (one write, no loop), no code methods (writers do everything).
2. Metrics that are not the judge: requirement checks passed, edits outside the regions, tokens, calls.
3. A larger edit benchmark of long documents (the simulated student of 2026-12-07, 67 pages), released.
4. A second model at least.
5. Work only a planner does: methods that compete, with costs (code, writer or new plan), or methods learnt from traces (as Xu and Muñoz-Avila), checked with pandaPI.

## 8. Removed modes

All of them run at commit `5941581340`.

| mode | what it was | result | why it went |
|---|---|---|---|
| `scoped` | the agent loop, where a planner call sets the tools and the edit regions; `request_scope` asks for more | Phase B: 12/12 clean, 8% fewer input tokens than `default`; never run on TeXpert | no safety gain on those edits |
| `req` | the agent loop, with symbolic checks fed back when it stops | 2 TeXpert tasks only: mean 9.0, 661k tokens per task | Phase C: 3–4× the calls for the same output |
| `orders` | `htn` without the decomposition: the planner names preamble and bibliography regions itself | TeXpert Hard: 8.1 (3 failed), second version 8.9 (0 failed, 21.6k tokens) | a second strategy to maintain next to `htn` |
| `hybrid` | `htn` with the planner writing the preamble itself | TeXpert Hard: 9.225 (33.9k tokens) | one more variant of the same pipeline, within noise of it |
| `htn-agent` | the `htn` plan as a to-do list for the agent loop, `mark_done` checking each objective | 16 TeXpert Hard tasks: mean 8.438, 1 failed, 297k tokens per task | about 10× the tokens |

Also removed: the placement rules (`latex/placement.js`, which constructs compile inside which containers) and the script that rendered pairs of feature slots. They existed because features enforced constructs. What they taught that is still needed is in the `how` texts of `features.js`.
