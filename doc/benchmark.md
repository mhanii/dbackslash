# Benchmark Harness

Offline harness for measuring LLM performance on LaTeX-generation tasks. Located at `services/llm-agent/app/js/benchmark/`.

Drives a chosen pipeline (`direct-llm` or `agent`) over a chosen dataset (currently TeXpert) and emits per-task JSONL plus an aggregate summary.

Two pipelines with very different footprints:

- **`direct-llm`** — the OP1c baseline. One LLM call → one file. Deliberately decoupled from the live agent service: does not touch MongoDB, Redis, document-updater, or the web auth stack — talks to CLSI directly.
- **`agent`** — the OP2a technique harness. Drives the LIVE agent (`AgentManager` + real tools) against a fresh throwaway project per task, then extracts the resulting files for the same compile + judge evaluation. Requires the full dev stack running (web, document-updater, mongo, redis, clsi, docstore). The reasoning technique under test is a `bench-*` agent from `agents/registry.js`, selected with `--agent`.

## Scoring

Each task gets two scores:

| Score | Source | Meaning |
|---|---|---|
| `compile.compileSuccess` | CLSI compile of the model output | Did the LaTeX compile to a non-empty PDF? |
| `judge.score` | LLM-as-judge | `-1` if compile failed (no LLM call). `0–10` integer rubric otherwise. |

The judge sees the task description, the verified reference solution, and the model's output, and is told not to penalise stylistic differences. Scoring is rubric-based (0-3 fail / 4-6 partial / 7-9 largely correct / 10 complete).

## Quick Start

### 1. Configure the API Key

Put your Portkey key in `develop/.env` (gitignored — copy from `develop/.env.example`):

```
PORTKEY_API_KEY=Sbf**********************5bG
LLM_MODEL=@deepseek/deepseek-v4-flash
```

### 2. Download the Dataset (one-time)

```bash
docker compose -f develop/docker-compose.yml -f develop/docker-compose.dev.yml exec \
  llm-agent node /overleaf/services/llm-agent/app/js/benchmark/scripts/download-texpert.mjs
```

### 3. Smoke Test (5 Simple tasks)

```bash
docker compose -f develop/docker-compose.yml -f develop/docker-compose.dev.yml exec \
  llm-agent node /overleaf/services/llm-agent/app/js/benchmark/cli.mjs run \
    --pipeline direct-llm --dataset texpert \
    --difficulty Simple --limit 5 \
    --output app/js/benchmark/runs/smoke.jsonl
```

### 4. Full Baseline (~30–60 min for 440 tasks at concurrency=1)

```bash
docker compose ... exec llm-agent \
  node /overleaf/services/llm-agent/app/js/benchmark/cli.mjs run \
    --pipeline direct-llm --dataset texpert \
    --output app/js/benchmark/runs/baseline.jsonl
```

Use `--no-judge` to skip LLM-as-judge (faster, but no quality score on passing rows).

The runner and the judge are separate: `run --no-judge` only generates and compiles, and `judge` only scores what a run saved (no agent, no compile), for another judge or to measure the judge's noise:

```shell
node app/js/benchmark/cli.mjs judge --input app/js/benchmark/runs/a.jsonl --output app/js/benchmark/runs/a-again.jsonl --batch-size 5
```

## The `agent` Pipeline (OP2a Reasoning Techniques)

Runs each task through the live agent against a fresh throwaway project:

1. `POST /internal/agent/create-project` (web) seeds a project with a minimal `\documentclass{article}` skeleton in `main.tex`, owned by the benchmark user.
2. `GET /internal/project/:pid/agent/context` (web) returns the file tree with docIds.
3. The run executes in-process (`createRun` + `await AgentManager.run(...)`) with `chatHistory: []` and a synthetic `conversationId` — same loop, same tools, same tracked-changes edit path as the product.
4. Final files are read back from document-updater (raw doc text is the accept-all-changes view) and handed to the same compile + judge evaluators as `direct-llm`. Multi-file outputs are compiled as-is and flattened (`\input`/`\include` inlined) for the judge.

Projects are **not** deleted afterwards — they double as a browsable trace (`bench-<agent>-<taskId>-<ts>` under the benchmark user).

```bash
docker compose ... exec llm-agent \
  node /overleaf/services/llm-agent/app/js/benchmark/cli.mjs run \
    --pipeline agent --agent bench-refine --dataset texpert \
    --difficulty Hard \
    --output app/js/benchmark/runs/hard-refine.jsonl
```

The project owner resolves from `--user-id`, then `BENCHMARK_USER_ID`, then the first user in Mongo. `--model` overrides the agent's model for both generation steps and the recorded step metadata, and `--temperature` overrides the agent's temperature.

### Temperature must be controlled

Every `bench-*` agent pins `temperature: 0` in the registry, and `direct-llm` should be run with `--temperature 0` when it is used as the comparison arm.

This is not a tuning preference — it is what makes the comparison mean anything. With sampling left at the provider default, the *same* task on the *same* agent flips between pass and fail across identical runs, so a 2–3 task difference between two techniques over `n=40` is indistinguishable from noise. Measured on the Hard bucket, pinning temperature moved `direct-llm` from 82.5% to 92.5% compile pass on its own — larger than any technique effect we are trying to detect.

The consequence for OP1c: the original 440-task baseline (98.0% overall, judge 9.17) was run at default sampling and is **not** a temperature-matched reference for OP2a. Use a `--temperature 0` baseline for any technique comparison.

### Bench agents (the technique matrix)

Defined in `services/llm-agent/app/js/agents/registry.js`; each is a prompt + tool subset. Single-file agents cannot create/delete/move files, forcing everything into `main.tex`.

| Agent | Technique | Compiler feedback | Files |
|---|---|---|---|
| `bench-base` | none (tool-loop baseline) | no | single |
| `bench-cot` | Chain-of-Thought (plan first) | no | single |
| `bench-selfcritique` | Self-Refine (self-critique loop) | no | single |
| `bench-react` | ReAct (reason–act–observe) | yes | single |
| `bench-refine` | Reflexion-style (draft–compile–fix), with `pdf_facts` since 14 Dec 2026 | yes | single |
| `bench-multi` | decomposition into `\input` parts | yes | multi |
| `bench-rag` | RAG: `bench-refine` plus `search_docs`, the same prompt. Runs before 14 Dec 2026 had its own prompt, no compiler and no `pdf_facts` | yes | single |
| `bench-rag-refine` | RAG + Reflexion-style: lookup, draft–compile–fix, lookup on command errors | yes | single |
| `bench-htn` | the HTN planner (`planner/`): plan, decomposition, writers at the same time, checks on the compiled result; `--features N` sets how many features the planner knows (default 50); `example-image` is its only image | yes | multi |
| `bench-htn-auto` | `bench-htn`, but a document with no text yet is written by one writer (the planner plans it in parts when one answer cannot hold it) | yes | multi |
| `bench-htn-solo` | `bench-htn` without the planner LLM: one writer for the whole file, with all the htn code | yes | multi |

The planned arms (`bench-htn*`) reply by code, since no user reads it. Their runs are recorded as steps named `planner.*`, and the prompt of each LLM step is in the collection `agent_step_inputs`, not in the run (see [Types & Schemas](./types-and-schemas.md)). Run counts and scores: [htn-llm-research.md](./htn-llm-research.md).

Comparing `bench-*` rows against each other isolates the prompting technique (same tools within each feedback group); comparing against `direct-llm` measures the whole agentic apparatus. Compile-iteration counts are derivable from each row's `steps[].metadata.toolCalls`.

## Output Shape

Each row in the JSONL:

```json
{
  "taskId": "02BE9B93",
  "difficulty": "Simple",
  "config": { "pipeline": "direct-llm", "model": "gpt-4o", "datasetVersion": "TeXpert@main" },
  "prompt": "Create a document with...",
  "reference": "\\documentclass{article}...",
  "output": {
    "entrypoint": "main.tex",
    "files": [{ "path": "main.tex", "content": "..." }]
  },
  "compile": { "compileSuccess": true, "errorCount": 0, "errors": [], "compileMs": 312, "pdfSizeBytes": 12544 },
  "judge": { "score": 9, "reason": "Mostly correct, minor stylistic differences.", "model": "@gemini/gemini-3.1-pro-preview", "inputTokens": 280, "outputTokens": 22, "latencyMs": 410 },
  "tokens": { "input": 142, "output": 287 },
  "latencyMs": 1843,
  "steps": [...],
  "error": null
}
```

A saved run is never written over: an `--output` that exists is an error. A sibling `<output>.summary.json` keeps the arguments of the run (add `--commit <sha>` to record the code) and aggregates compile pass-rate, mean errors, mean tokens, mean latency, and (when judge is enabled) `judgeMeanScore` (over all rows including `-1` for compile fails) and `judgeMeanScoreOnPass` (mean over compile-passes only) per difficulty bucket.

## Cost-Normalised Analysis

`scripts/reward-analysis.mjs` compares the OP2a technique arms on one axis. It reads `runs/{hard,avg}-<arm>.jsonl`, prices each task from its token counts via `cost/priceTable.js`, and reports per arm: mean residual errors, cost per task, `reward = −errors − λ·cost`, whether the arm is on the (cost, errors) Pareto frontier, and the break-even price per avoided error against `direct-llm`. It also writes a two-panel SVG scatter. Runs on the host with no stack:

```shell
node app/js/benchmark/scripts/reward-analysis.mjs [--lambda 100] [--runs-dir <dir>] [--svg <path>]
```

It refuses to score a bucket containing `pipeline-error` or `harness-error` rows. Results and interpretation: `doc/op2a-results.md` §4.1.

## Adding a New Pipeline

1. Create `pipelines/MyPipeline.js` extending `Pipeline`.
2. Implement `run(input)` returning `{ files, entrypoint, steps, totals }`. Multiple files are fine — the evaluator forwards them all to CLSI as `resources`.
3. Register in `pipelines/index.js`'s `REGISTRY`.

## Adding a New Dataset

1. Create `datasets/MyDataset.js` extending `Dataset`.
2. Implement `load()` and `iter(filter)`. Yield normalised tasks `{ id, prompt, reference, difficulty, raw }`.
3. Register in `datasets/index.js`'s `REGISTRY`.

If the dataset lives on HuggingFace, add a `scripts/download-<name>.mjs` that fetches the raw file(s) into `data/`. The `data/` and `runs/` directories are gitignored.

## Adding a New Provider

The provider abstraction lives at `services/llm-agent/app/js/providers/`. The live agent service uses `vercelPortkey.js` which returns Vercel AI SDK model instances routed through Portkey. Most model swaps are Portkey config changes rather than new provider files. If you need a non-Portkey provider, add a new adapter file that returns a Vercel `LanguageModel` and wire it into `createModel()`.

## Environment

| Var | Required | Notes |
|---|---|---|
| `PORTKEY_API_KEY` | yes | Portkey gateway API key |
| `PORTKEY_VIRTUAL_KEY` | one of | Routes to a Portkey-configured underlying provider |
| `PORTKEY_CONFIG` | one of | Alternative: full Portkey config id |
| `PORTKEY_BASE_URL` | no | Self-hosted Portkey gateway URL |
| `LLM_MODEL` | no | Default generation model if `--model` is omitted |
| `CLSI_HOST` | no | Default `clsi` (Docker internal) or `127.0.0.1` (host) |
| `CLSI_PORT` | no | Default `3013` |
| `LLM_CACHE` | no | `1`: every LLM call (planner, writers, agents, judge) is answered from the `llm_cache` Mongo collection when the same prompt was sent before; see below |
| `LLM_CACHE_STORE` | no | `0`: do not store LLM answers in `llm_cache` (they are stored by default, in every run) |

### The LLM cache (`LLM_CACHE=1`)

The same input gets the same output. `providers/cache.js` stores every answer, in every run, under the model and the whole prompt (system prompt, messages, tool results, earlier answers), whatever code sent it. With `LLM_CACHE=1` a prompt sent before is answered from the `llm_cache` collection, and only a new one is paid; without it every call is paid, and its answer is stored after the others for that prompt. Change the writers, and the planner's calls before them still come from the cache. The n-th identical prompt of a run gets the n-th stored answer, so a retry is not answered with the answer it retries. The CLI and `e2e-scoped-edits.mjs` print how many answers came from the cache.

- Tool definitions and settings such as the temperature are not part of the key: old runs did not record them.
- Token counts and costs in the results are those of the original calls, so runs stay comparable; they are not what was paid.
- A cached rerun repeats the old answers: it measures a change of code, not the noise between runs. For that, run without the cache.

**Every call recorded before the cache is in it too** (`scripts/fill-llm-cache.mjs`; it sends nothing to a provider, only adds what is not there, and may run at any time): every step of `agent_runs` with its messages and answer, from the first run on, and the judge's verdicts in `benchmark/runs/*.jsonl`. The judge's requests were not recorded, so they are made again with the judge as it was on the day of each run, from its versions in git (the script says how to export them). Not in it: the answers of the `direct-llm` pipeline, whose rows keep only the files taken from the answer.

```shell
docker compose exec llm-agent node app/js/scripts/fill-llm-cache.mjs --judges /tmp/judges
```

On 2026-12-09: 21,075 answers from 4,465 runs and 2,826 verdicts (22,711 different prompts). A TeXpert Hard task took 220 s and 11 paid calls, its cached rerun 4 s and none.

## Out of Scope (Deliberate)

- ReAct / Self-Refine / Reflexion / HITL pipelines (OP2/OP3)
- MongoDB result storage / web UI for browsing runs
- Multi-provider runs in a single invocation
- Multi-judge ensembles (today: single judge model)
