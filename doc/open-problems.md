# Open problems

What is known to be wrong or missing, and not decided or built yet.

How this file works:
- One section per idea or part of the system. An item lives in the section of the idea it belongs to, so dropping an idea means deleting its section, and none of its items stays behind.
- An item is deleted when it is solved or no longer matters: no ticked boxes, git history keeps it. Say in the commit what solved it.
- Each item: a short title, since when, what shows it (a task id, a run, a commit), and the next step if one is known.
- A design decision that needs the owner is marked **(ask)**.

The items of 2026-12-10 come from reading the whole loop, from the request to the reply, against the prompts of run `6b19d24f1cd3b953dabff1c7` (TeXpert FC3CAD6C, on fd175dead3).

## Planner (`planner/plan.js`, `planner/view.js`, `planner/index.js`)

- **Input tokens are about 10 times those of the planner before tools** (since 2026-12-07). TeXpert Hard on fd175dead3: 42.8k input per task, 3.77 planner calls (1.55 reads). Each call sends the system prompt again, with 50 features (about 6.6k), and the answer to the user is a call of about 9-10k (FC3CAD6C step 19: 9.2k for three sentences). Next: features as one line each, the parts that do not change first, a cheaper answer to the user. Judge each change on the edit scenarios and on cost. **(ask)** before a TeXpert run.
- **The HDDL problem of every plan is built and thrown away** (since 2026-12-10). `fitPlan` writes `plan.problem` (with an ordering of every pair of tasks), and nothing reads it at run time; the check with pandaPI used a script outside the repository. Next: build it only where it is used, or record it.
- **The planner's context across chat messages is designed but not built** (agreed 2026-12-07). Each request starts a new planner, which gets only the earlier messages (`describeRequest`: every user message, the last replies). Agreed: the planner's conversation is kept (user messages, its reasoning, replies), its plans and their result in short, each file it read as one line ("read results.tex sec:2"), the map rebuilt; the writers' prompts and reads are dropped.
- **A wrong check from the planner costs a second plan** (since 2026-12-07). `booktabs-table` of `e2e-scoped-edits.mjs`, 2026-12-09: a check of 5 rows on a table of 4 failed, the writer could not meet it, and a second plan was needed. TeXpert on 5198cb5319: a check of a 3×3 table where the request led to 7 rows (the arXiv paper task, 124k input tokens). A check can also bend the document towards something the user did not ask for.
- **The planner reads the project again before it answers** (since 2026-12-10). Edit scenarios on the worktree of 2026-12-10, `booktabs-table`, `add-citation` and `fit-table`: after "every fact was tested", it reads the region "to say what changed" or to check a writer's note, one call each; on fd175dead3 it did not. Its reasoning cites "Say only what is in the result". On TeXpert Hard (5198cb5319) it also calls `pdf_facts`, which compiles: three times in the task of 2 rows × 6 columns. A writer's note that only informs ("Added \\usepackage{float} to the preamble"), against its system prompt, makes it check as well. Next: tell it what changed, so it needs no read.
- **The planner gave the preamble an order with a feature only text can meet** (since 2026-12-10). FC3CAD6C: `page-breaks: minPages 6` on the preamble order w1, whose writer is then told "enough content for the pages the request asks for" and can write no content.

## Writers: what they see (`planner/context.js`, `planner/writer.js`)

- **The writer's tools read two different projects** (since 2026-12-10). `read_file` reads the draft, and waits for whoever is writing the lines; `grep` and `get_outline` read the live document and wait for nobody, so they return old text of a region being rewritten, and know no file that is still only in the draft.
- **What a writer sees depends on how fast the others are** (since 2026-12-07). Its first prompt shows the project, and the list of files, as they are when it starts, so the same answers lead to other requests. F5AA57C3 and 1D3ECE2D, replayed on 2026-12-09: another writer had or had not written yet. Runs are less repeatable, and the LLM cache misses from there on. Next: show every writer the project as it was at the start of the round, and new text only through a read that waits.
- **Writers avoid packages that are not loaded yet, or leave notes about them** (since 2026-12-10). `three-files` (edit scenarios, 2026-12-10): a writer saw that `main.tex` loads only amsmath and tikz and wrote `\\hline` instead of booktabs rules; in `booktabs-table` and in TeXpert 6BC0E705 (5198cb5319) a writer left a note that booktabs must be loaded. In 6BC0E705 that note let the planner re-check everything and make two more plans: 215k input tokens against 56k on fd175dead3. Their system prompt said the packages they use are loaded for them; it now says why they may not see it yet, and to leave no note about a package. Next: measure it on the edit scenarios and TeXpert.
- **Writers read what they already see whole** (since 2026-12-07). A read of a file that is in the prompt costs a call. Since d39ff48720 they get every file with its size and have no `list_files`; whether they still read whole files they see is not measured yet.

## Prompt texts: features, checks, tools (`planner/features.js`, `planner/checks.js`, `tools/prompts/`)

- **What a writer in the app does when a figure has no image file is not decided** (since 2026-12-07). Since 2026-12-10 the features name no placeholder image, and only `bench-htn` gives its writers one (`image: 'example-image'`, `agents/registry.js`); before, the figure feature listed `example-image-a`, `-b`, `-c`, and writers invented `-d`, `-1` … `-4`, `-3x2`, `-square` (fd175dead3, 7 errors). **(ask)**
- **`pdf_facts` reports every overfull box twice** (since 2026-12-10), as `overfull_box` and as `overflow` (`pdf/facts.js`).
- **A caption in a longtable reported as a row too wide gets the advice for a cell** (since 2026-12-10). TeXpert B3AD614A on 5198cb5319: "345pt too wide at main.tex:33: \\caption{Complex Table}" (345pt is the text width), with the advice to widen a column; the writer's workarounds broke the compile, and a second plan was needed (196k input tokens). Next: read the log of that compile, and say what is wrong with a caption row.

## Messages (`context/render.js`)

- **Text next to a tool call is replayed after the tool results** (since 2026-12-10). `runAgentLoop` adds reasoning, calls, results, then the text of the same step, and `renderContextItems` keeps that order, so the model sees its remark after the answers to its calls.

## Checks (`planner/checks.js`)

- **TikZ labels that overlap each other are not noticed** (since 2026-12-07). Since fd175dead3 a label with a line or the edge of a box under it is found; text on text is not.

## Benchmark and cost (`benchmark/`, `providers/`)

- **Costs ignore DeepSeek's own prompt cache** (since 2026-12-09). DeepSeek answers a repeated start of a prompt from its cache (4,608 of 4,845 input tokens in a test) at a lower price, which `cost/priceTable.js` does not know. Reported costs are higher than what is paid.
- **An API error stops a task** (since 2026-12-09). "Failed to process successful response" ended EB5256AD and 7D2F1053 in `hard-htn-current.jsonl`; run again, they scored 9 and 8. Nothing retries the call.
- **A date in the PDF makes runs differ** (since 2026-12-09). 6BC0E705 prints the time of the compile, `pdf_facts` shows it to the writer, and the request is new in every run: the LLM cache cannot answer it.
