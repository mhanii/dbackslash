# Open problems

What is known to be wrong or missing, and not decided or built yet.

How this file works:
- One section per idea or part of the system. An item lives in the section of the idea it belongs to, so dropping an idea means deleting its section, and none of its items stays behind.
- An item is deleted when it is solved or no longer matters: no ticked boxes, git history keeps it. Say in the commit what solved it.
- Each item: a short title, since when, what shows it (a task id, a run, a commit), and the next step if one is known.
- A design decision that needs the owner is marked **(ask)**.

## Planner (`planner/plan.js`, `planner/view.js`)

- **Input tokens are about 10 times those of the planner before tools** (since 2026-12-07). TeXpert Hard, `hard-htn-current.jsonl`: per task 3.9 planner calls of 8.7k input each (34k) and 3.6 writer calls of 6.2k (22k), against 5.7k in all for one plan and one write. Each call sends the prompt again, with 50 features and the tool descriptions (about 6.6k); the planner reads a document of three lines, a rejected plan costs a call, and the answer to the user is a call of about 10k. Next: split the tokens by step and count rejections by reason, then try features as one line each, no read of a document it was shown whole, a short call for the answer, and the parts that do not change first. Judge each change on the edit scenarios and on cost. **(ask)** before a TeXpert run.
- **The planner's context across chat messages is not designed** (since 2026-12-06). Each request starts a new planner. What it keeps from earlier requests (plans, results, what the user corrected) is open.
- **A wrong check from the planner costs a second plan** (since 2026-12-07). `booktabs-table` of `e2e-scoped-edits.mjs`, 2026-12-09: a check of 5 rows on a table of 4 failed, the writer could not meet it, and a second plan was needed. A check can also bend the document towards something the user did not ask for.

## Checks (`planner/checks.js`)

- **TikZ labels that overlap lines or boxes are not noticed** (since 2026-12-07). No check looks at the drawing.
- **Column widths the plan asks for are not checked** (since 2026-12-07). 7981DE93 (2026-12-07): 1 : 1.5 : 1 was asked, three equal columns were written, and every check passed. It scored 10 in the next run, but nothing tests it.

## Writers (`planner/writer.js`, `planner/turns.js`)

- **What a writer sees depends on how fast the others are** (since 2026-12-07). Its first prompt shows the project as it is when it starts, and `list_files` what exists at that moment, so the same answers lead to other requests. F5AA57C3 and 1D3ECE2D, replayed on 2026-12-09: another writer had or had not written yet. Runs are less repeatable, and the LLM cache misses from there on. Next: show every writer the project as it was at the start of the round, and new text only through a read that waits.
- **Writers read what they already see whole** (since 2026-12-07). A read of a file that is in the prompt costs a call.
- **A writer added a placeholder image nobody asked for** (since 2026-12-07).

## Benchmark and cost (`benchmark/`, `providers/`)

- **Costs ignore DeepSeek's own prompt cache** (since 2026-12-09). DeepSeek answers a repeated start of a prompt from its cache (4,608 of 4,845 input tokens in a test) at a lower price, which `cost/priceTable.js` does not know. Reported costs are higher than what is paid.
- **An API error stops a task** (since 2026-12-09). "Failed to process successful response" ended EB5256AD and 7D2F1053 in `hard-htn-current.jsonl`; run again, they scored 9 and 8. Nothing retries the call.
- **A date in the PDF makes runs differ** (since 2026-12-09). 6BC0E705 prints the time of the compile, `pdf_facts` shows it to the writer, and the request is new in every run: the LLM cache cannot answer it.

## Reviews

- **Greptile has not reviewed PR #65 since 2026-12-07** (3/5 on `93d83dab19`), although commits were pushed since. Next: its retrigger link, once.
