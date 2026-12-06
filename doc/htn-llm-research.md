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

### Work orders: the planner → executor contract

`planner/orders.js`:

1. **One planner call** sees the whole project, numbered, plus the anchor ids. It writes one **work order** per region: anchor, intent (its decisions, concise) and a **contract**, i.e. checks on that region's text.
2. **One executor call**, which is not an agent:
   - sees the project once, with every order's region marked inline (`%%>>> BEGIN w1 … %%<<< END w1`);
   - gets each order's intent and its contract rendered exactly as it will be evaluated (`renderCheck`: "must contain the exact text …", "must NOT contain …");
   - returns the full new text of every region.
3. **Code** applies the edits end to start as tracked changes, compiles and checks.
4. **Repair** happens only on failure:
   - It gets only the owning orders, the failures, the offending source lines and the preamble.
   - Compile errors are attributed to orders by line. CLSI paths come as `./main.tex`, so they are normalised first.
   - Reference/PDF failures are dropped while the compile fails, because they are consequences of the error.
5. **Context budget:**

   | call | sees |
   |---|---|
   | planner | the whole project |
   | executor | the project once, regions marked inline, no second copy |
   | repair | failing orders + preamble only |

   - Projects over 60k characters fall back to preambles + region texts.
   - Output caps (planner 24k, fill 32k, repair 24k tokens) cut runaway reasoning; one repair had run to 65k tokens before the path bug was fixed.
6. **Inspectability:** every planner/executor step stores its system prompt, prompt and raw reply on the run.

**Results**, deepseek-v4-flash, t=0, 2 reps each (`compare-2026-12-05T18-00-04`, `scoped-edits-2026-12-05T18-06-20`):

| scenario | `default` (free loop) | `htn` (work orders) |
|---|---|---|
| 6 exact changes (9 gold checks) | 5–7 calls, ~35k input, 9/9 | 2 calls, ~3.1k input, 9/9 |
| "improve how it looks" | 9–10 calls, rewrote 43–51% of lines | 2 calls, rewrote 14–17% |
| "add details to Methods" | 5–9 calls | 2 calls |
| 4 scoped-edit scenarios ×2 | 8/8 clean, avg 30.7k input, $0.0029, 9.1 s | 8/8 clean, avg 2.5k input, $0.0013, 6.9 s |

- All 24 `htn` runs: exactly 2 LLM calls, 0 repairs, input tokens 12–15× lower.
- On the exact-change task, cost and time are about even: the planner's hidden reasoning (~2k output tokens) offsets the input saving.

### Phase D: HTN decomposition (2026-12-05)

`planner/domain/latex.hddl` + `planner/hddl.js` (parser and domain checks) + `planner/htn.js` (total-order, SHOP-style decomposition with backtracking):

- **The planner never writes HDDL.** L2HP found LLM-written HDDL valid in 1.3% of cases. Instead the planner emits a **task network** over the domain's compound tasks:
  - `edit`, `new-file`, `cite`, `use-package`, `rename-file`, `remove-file`
  - each region argument is a work order
- **Preconditions are evaluated on the live project:** `package-loaded` (including options, class-loaded and package-loaded packages), `bib-has`, `entry-given`, `bib-target` (entry kind matches thebibliography vs .bib), `file-exists`, `referenced`.
- **Methods encode what an agent tends to forget:**
  - renaming updates every `\input`/`\include`/`\includegraphics`/`\bibliography` reference
  - removing a still-referenced file has no method, and the planner is told where it is referenced
  - citing a new key inserts its entry first
  - every edit ends in `ensure-dependencies`
- **A network that does not decompose goes back to the planner with the failed precondition,** e.g. `m-cite-new needs (entry-given b)`. It gets one correction round, shared with unknown-anchor errors.
- **Primitives are either generative or deterministic:**

  | kind | primitives | run by |
  |---|---|---|
  | generative | `write-region`, `write-new-file` | one executor call |
  | deterministic | `insert-package`, `insert-bib-entry`, `move-file`, `delete-file`, `update-references`, `ensure-dependencies` | code (`planner/latexOps.js`) |

- **Execution order:** file operations, then the batched fill, then deterministic content steps in plan order, each re-checking its precondition on the live text.
  - Code never edits text the executor is rewriting from an older copy.
  - `ensure-dependencies` loads what the new text needs, using unambiguous provider facts in `planner/domain/packages.js`. It also moves any `\usepackage` the executor wrote into the body ("Can be used only in preamble", seen on TeXpert Hard).
  - Package edge cases handled:
    - a missing option is added in place, or via `\PassOptionsToPackage` when the class/another package loads it;
    - new packages go before `hyperref`, except `cleveref`;
    - inserts land after multi-line `\usepackage`.
- **Repair order:**
  1. symbolic: packages named by compile errors ("Undefined control sequence" on a line, "Environment X undefined") and stray `\usepackage`, with no LLM;
  2. then the targeted LLM repair.

**Where a construct can go (`latex/placement.js`, 2026-12-06).** Some LaTeX constructs cannot compile in some containers, whichever feature or model wrote them. Six rules, each a fatal pdflatex error:

| rule | construct | fails inside |
|---|---|---|
| `float` | figure, table, algorithm environments | a table cell, minipage, box command argument, note, another float |
| `subfloat` / `caption` | subfigure, `\subcaptionbox`; `\caption` | anywhere without a float around it or `\captionsetup{type=..}` before it |
| `longtable-caption` | `\caption`, `\captionof`, `\captionsetup`, sub-figures | a longtable cell (the table's caption is fine as a row of its own) |
| `longtable-place` | longtable | multicols, a table cell, a two-column page |
| `cell-alignment` | `\centering`, `\raggedright`, `\raggedleft` (in the cell or the last column's `>{..}`) | the last cell of a row ended by `\\` that more rows or rules follow |
| `verbatim` | `\verb`, verbatim, lstlisting, minted | a command argument, a tabularx body |

- **Read from the source tree:** environments and command arguments, comments masked, `\iffalse` blocks and verbatim bodies skipped. The document's own commands are judged where they are used (their body replaces the use). What the document defines is not guessed at: definitions place nothing; inside its own environments the float, caption and verbatim rules say nothing; after it rebinds `\caption` the caption rules say nothing. `[H]` with the float package is not a float.
- **Used twice:** every order gets a `placement` check (whole file, reported for the order's region) with the line and what to write instead; and `applyFeatures` drops a feature's hints and checks that require a construct which fails where the order puts the feature (`cellContents` puts figures in cells, `multipage` makes them longtable cells, `columns` puts content in columns), recorded as `placementConflicts`, showing the rule's alternative instead. A6F96BAB (figures with captions in a multipage table) failed to compile in both htn-50 runs on the direct DeepSeek provider because the figure feature asked for a float with sub-figures there; after the fix it scored 10 (one run).
- **Verified:** `app/js/scripts/placement-matrix.mjs` compiles 176 construct × container and boundary cases with pdflatex and compares (0 disagreements). On the 1267 unique final documents of the benchmark runs: 0 reports on the 1022 that compile; 27 of the 245 that fail are reported, and every failure with one of these errors is reported except where the document rebinds `\caption` itself.

**Everything fits the text width (2026-12-06).** Overflow used to be checked only when the planner asked for it: a table 207pt too wide passed all 19 checks (B3AD614A). Every order now gets a `pdf_fits` check from TeX's own overfull reports: 10pt or more, on lines the order wrote (a wide table that was already in the region does not count). On the 80 documents of htn-50 and hybrid-50, the 12 above 10pt scored 8.67 on average, the rest 9.26.

**`refs_resolved` reads named references only.** biblatex with the `ieee` style on the BibTeX backend makes LaTeX print "There were undefined references" when every citation resolves. The check believed it, and the repair added a second bibliography (40F05998).

**Slots that paint over each other (`scripts/feature-pairs.mjs`, 2026-12-06).** Two slots can each compile and pass their checks while one hides the other in the PDF. `derive` gets all the order's features, so a slot can ask for the construct that shows both. The script renders each pair and reads the pixels or the page text:

| slots | what went wrong | what the hint asks for |
|---|---|---|
| `rowColors` + `columnColors` | `\rowcolors` covers `\columncolor` completely | `\cellcolor` per column, shade picked by `\rownum` |
| the same + a header row | `\rowcolor` on the header is covered | `\cellcolor` in each header cell |
| `rowColors` or `columnColors` + `mergedCells` | the next row's colour covers part of a `\multirow` written in its first row | `\multirow{-n}` in the last row |
| `oddEvenHeader` | longtable typesets `\endhead` once: `\ifodd\value{page}` in it shows the same header on every page | a second header (`\endevenhead`), chosen as each page starts |

**Running the arms separately.** Work orders and HTN are two strategies of one pipeline (`planner/strategies.js`). They share the planner prompt skeleton, the executor, the checks and the repair, and differ in three things:

| | `orders` | `htn` |
|---|---|---|
| tasks | `rename-file`, `remove-file` only | the domain's compound tasks |
| expansion | one task → one primitive | HTN decomposition |
| symbolic repair | yes (packages named by compile errors, option clashes) | yes |

- Under `orders`, the planner must name implied regions as orders (preamble, bibliography).
- Agents: `orders`/`bench-orders` and `htn`/`bench-htn`.

**htn-agent: the plan as a to-do list (2026-12-06).** Same planner call, features and decomposition as `htn`, but the executor is the agent loop instead of one fill call (`planner/agenda.js`):
- code runs the file operations only (renames with their reference updates, removals); packages, class options and bibliography entries are left to the agent
- the to-do list: a `preamble` objective for the plan's packages and class options (folded into the order that owns the preamble, if any), then one objective per order with its intent, construct hints, citations and checks
- only the current objective's regions may be edited, and only the tools they need are offered; a region an earlier objective changed is re-resolved by its anchor when its objective starts
- `mark_done` runs the objective's checks plus a compile (errors only before the last objective, since the body may still be empty); failing checks refuse it twice, then it is accepted with the failures recorded
- `request_scope` returns at once and the arbiter decides in the background; the decision appears in the plan step
- an edit counts as in scope when the text it effectively changes lies in a region or the whitespace around one (`narrowEdit`): quoting `\begin{document}` to fill an empty body is no longer rejected. In the first smoke runs, about 50 of 58 rejections were of that kind.
- The e2e scripts default to `--agents default,orders,htn`.
