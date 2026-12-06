# OP2a — Reasoning Techniques for LaTeX Generation: Experimental Results

Comparison of six agent reasoning techniques against a one-shot LLM baseline on
LaTeX document generation. Corresponds to objective OP2a of the grant proposal.

**Headline result:** external compiler feedback produces a large, replicated
reduction in residual LaTeX errors. Prompt-only reasoning scaffolds do not — and
on the Average bucket, tool use *without* verification is significantly **worse**
than one-shot generation.

---

## 1. Setup

| | |
|---|---|
| Dataset | TeXpert (`knowledge-verse-ai/TeXpert`), buckets Hard (n=40) and Average (n=150) |
| Generation model | `@deepseek/deepseek-v4-flash`, **temperature 0** |
| Judge model | `@deepseek/deepseek-v4-pro`, 0–10 rubric, `-1` on compile failure |
| Step budget | **`maxSteps: 40`, uniform across all six agents** |
| Compile | CLSI, `pdflatex`, 60 s, run independently of the agent after the fact |
| Rows | 1330 total, 0 dropped |

Each agent is a `bench-*` entry in `agents/registry.js` — a system prompt plus a
tool subset. The runtime is identical for every arm (verified: no agent-name or
tool-name branching exists in `AgentManager` or `tools/index.js`; the loop reads
only `allowedTools`, `model`, `temperature`, `maxSteps`).

| arm | technique | compiler | files |
|---|---|---|---|
| `direct-llm` | one-shot, no tools (baseline) | no | single |
| `bench-base` | tool loop, no reasoning scaffold | no | single |
| `bench-cot` | Chain-of-Thought (plan first) | no | single |
| `bench-selfcritique` | Self-Refine (draft → critique → revise) | no | single |
| `bench-react` | ReAct (reason → act → observe) | **yes** | single |
| `bench-refine` | Reflexion-style (draft → compile → fix) | **yes** | single |
| `bench-multi` | decomposition into `\input` parts | **yes** | multi |

`bench-base` is the negative control: full agentic apparatus, no reasoning
method. `bench-selfcritique` vs `bench-refine` is the key contrast — near-identical
loop structure, differing only in whether the critique comes from the model
itself or from the compiler.

## 2. Results

### Hard (n=40)

| arm | compile | 95% CI | judge | on-pass | **mean errors** | **zero-error** | trunc | LLM calls |
|---|---|---|---|---|---|---|---|---|
| direct-llm | 95.0% | 83–99 | 7.50 | 7.95 | 1.63 | 16/38 | 0 | 1.0 |
| bench-base | 95.0% | 83–99 | 8.25 | 8.74 | 1.55 | 22/38 | 0 | 4.3 |
| bench-cot | 92.5% | 80–97 | 7.83 | 8.54 | 2.16 | 21/37 | 0 | 5.1 |
| bench-selfcritique | 92.5% | 80–97 | 8.32 | 9.08 | 0.65 | 27/37 | 0 | 11.3 |
| bench-react | **100%** | 91–100 | 8.07 | 8.07 | **0.05** | 39/40 | 0 | 10.7 |
| bench-refine | **100%** | 91–100 | 8.40 | 8.40 | **0.00** | **40/40** | 0 | 11.5 |
| bench-multi | **100%** | 91–100 | 7.30 | 7.30 | **0.07** | 38/40 | 0 | 17.9 |

### Average (n=150)

| arm | compile | 95% CI | judge | on-pass | **mean errors** | **zero-error** | trunc | LLM calls |
|---|---|---|---|---|---|---|---|---|
| direct-llm | 98.7% | 95–100 | 9.28 | 9.42 | 0.33 | 120/148 | 0 | 1.0 |
| bench-base | 98.0% | 94–99 | 9.14 | 9.35 | 0.84 | 108/147 | 0 | 4.7 |
| bench-cot | 98.0% | 94–99 | 9.51 | 9.73 | 0.72 | 110/147 | 0 | 4.4 |
| bench-selfcritique | 98.0% | 94–99 | 9.55 | 9.76 | 0.33 | 128/147 | 0 | 8.4 |
| bench-react | **100%** | 98–100 | 9.50 | 9.50 | **0.01** | 149/150 | 0 | 7.8 |
| bench-refine | **100%** | 98–100 | 9.23 | 9.23 | **0.01** | 149/150 | 0 | 8.1 |
| bench-multi | **100%** | 98–100 | 8.69 | 8.69 | **0.00** | **150/150** | 0 | 11.9 |

Zero truncations in every arm — the uniform step budget is not binding.

## 3. Statistical analysis

Paired tests against `direct-llm` on the same tasks. Compile rate: exact McNemar.
Judge and error count: sign-flip permutation (200k resamples). Holm correction
across the six comparisons within each bucket.

### Error count — the effect (lower is better)

| arm | Hard Δ | Hard adj-p | Average Δ | Average adj-p |
|---|---|---|---|---|
| bench-refine | **−1.850** | **<0.0001** ✔ | **−0.367** | **<0.0001** ✔ |
| bench-react | **−1.800** | **0.0001** ✔ | **−0.360** | **<0.0001** ✔ |
| bench-multi | **−1.775** | **<0.0001** ✔ | **−0.373** | **<0.0001** ✔ |
| bench-selfcritique | −0.350 | 1.000 | +0.007 | 1.000 |
| bench-cot | +0.425 | 1.000 | **+0.453** | **0.026** ✔ *worse* |
| bench-base | −0.250 | 1.000 | **+0.540** | **0.014** ✔ *worse* |

### Compile rate and judge score — no effect

Nothing is significant after correction in either bucket (adjusted p ≈ 0.90–1.00).
The single near-miss is `bench-multi` on judge in the Average bucket
(−0.59, adjusted p = 0.052).

## 4. Interpretation

**Three tiers, replicated across two independent buckets.**

1. **Compiler feedback works, and it is the only thing that does.**
   `bench-react`, `bench-refine`, and `bench-multi` drive residual errors to
   essentially zero (0.00–0.07 on Hard, 0.00–0.01 on Average) from a baseline of
   1.63 and 0.33. Every one of these is significant at p < 0.001 after correction
   in *both* buckets.

2. **Self-critique does nothing.** `bench-selfcritique` performs comparable
   reasoning work — 8–11 LLM calls per task versus the baseline's 1 — and moves
   the error count not at all (−0.35 n.s. on Hard, +0.007 n.s. on Average). Since
   its loop structure closely mirrors `bench-refine`, the difference isolates the
   *source* of the critique: external tool feedback, not reasoning effort, is the
   causal factor.

3. **Tool use without verification actively hurts.** On Average, `bench-base`
   (+0.54) and `bench-cot` (+0.45) produce significantly *more* errors than plain
   one-shot generation. Giving a model tools and a scaffold, but no way to check
   its own work, degrades output relative to simply asking it once.

**Compile rate is the wrong metric here.** Both baselines sit near ceiling
(95.0% Hard, 98.7% Average), leaving no headroom, and a 2–3 task flip is within
run-to-run noise (§5). Residual error count discriminates cleanly where the
binary pass/fail cannot: a document can "pass" — CLSI emits a PDF — while still
logging LaTeX errors. That is where the techniques separate.

**Cost.** The effect is not free. The compiler-feedback arms use 8–18 LLM calls
and 60–240k input tokens per task, versus 1 call and ~200 tokens for the
baseline — roughly a 300–1000× increase in input tokens for the error reduction.
Whether that is worth paying is the question the next subsection answers.

### 4.1 Cost-normalised comparison (reward)

The sequential-decision framing of OP1b needs a scalar reward that trades task
quality against the cost of reaching it. We use the simplest one that matches
what the harness already measures:

```
reward(arm) = −(mean residual errors) − λ · (mean cost per task, USD)
```

with λ the price placed on one avoided LaTeX error. Cost is computed per task
from the logged token counts and the model's list price (`cost/priceTable.js`),
so every arm — including the one-shot baseline — is priced identically. Rather
than fix λ, we report the **Pareto frontier** over (cost, errors) and each
arm's **break-even λ** against `direct-llm`: the price of one error at which
the arm stops paying for itself. Produced by
`benchmark/scripts/reward-analysis.mjs`; errors here are averaged over *all*
rows, compile failures included, so they sit above the on-pass means in §2 —
sharply so where an arm's failures carry many errors (`bench-selfcritique`
Hard: 0.65 on-pass vs 1.50 all-rows). A cost analysis must charge for the
failed runs too, since they were paid for.

![Cost vs residual errors, both buckets](./op2a-reward-analysis.png)

| arm | Hard cost | Hard errors | Pareto | break-even $/error | Avg cost | Avg errors | Pareto | break-even $/error |
|---|---|---|---|---|---|---|---|---|
| direct-llm | $0.0030 | 1.85 | ✔ | — | $0.0017 | 0.37 | ✔ | — |
| bench-base | $0.0079 | 1.60 | ✔ | $0.020 | $0.0037 | 0.91 | ✘ | never |
| bench-cot | $0.0127 | 2.28 | ✘ | never | $0.0056 | 0.83 | ✘ | never |
| bench-selfcritique | $0.0293 | 1.50 | ✘ | $0.075 | $0.0123 | 0.38 | ✘ | never |
| bench-react | $0.0278 | 0.05 | ✔ | $0.014 | $0.0093 | 0.01 | ✘ | $0.021 |
| bench-refine | $0.0300 | 0.00 | ✔ | $0.015 | $0.0082 | 0.01 | ✔ | $0.018 |
| bench-multi | $0.0328 | 0.08 | ✘ | $0.017 | $0.0116 | 0.00 | ✔ | $0.027 |

Three things the raw metrics in §2–3 could not say:

1. **Self-critique and CoT are dominated, not merely non-significant.** On
   Average, `bench-selfcritique` costs 1.5× `bench-refine` and leaves 50×
   the residual errors; on Hard it costs the same as `bench-refine` for
   infinitely more errors (1.50 vs 0.00). `bench-cot` is dominated by the
   baseline in both buckets: more expensive *and* more errors than asking
   once. Neither arm is on the frontier anywhere.
2. **Compiler feedback is cheap per error avoided.** `bench-refine` breaks
   even against the baseline at 1.5¢ per error on Hard and 1.8¢ on Average.
   Any user who values a clean compile log at more than two cents should run
   it. The 300–1000× token multiplier in the raw numbers overstates the
   trade-off because the baseline's absolute cost is a fraction of a cent.
3. **The frontier is short.** Hard: `direct-llm` → `bench-base` →
   `bench-react` → `bench-refine`. Average: `direct-llm` → `bench-refine` →
   `bench-multi`. Every other arm is strictly worse on both axes than
   something on that line.

The reward is heuristic — errors are a proxy for quality and the judge score
is too noisy to use here (§5) — and λ is a policy choice, not a measurement.
The Pareto set and the break-even prices do not depend on λ, which is why they
are the reported quantities.

**Caveat on `bench-multi`.** It achieves perfect compilation and the best
zero-error rate (150/150) but the *lowest* judge score on Average (8.69, −0.59,
adjusted p = 0.052). Decomposition appears to trade judged content quality for
guaranteed compilability. This is marginal and may partly reflect the judge
reacting to flattened multi-file documents; it should not be reported as a
finding without further work.

## 5. Methodological notes

Three confounds were found and fixed during this work. They matter more than any
single number above.

**Temperature must be pinned.** No `bench-*` agent originally set a temperature,
and `AgentPipeline` silently dropped the option, so every arm ran at provider
default sampling. Pinning `temperature: 0` moved the `direct-llm` Hard baseline
from 82.5% to 92.5% compile pass on its own — larger than any technique effect
being measured. **The original OP1c 440-task baseline (98.0%, judge 9.17) was run
at default sampling and is not a temperature-matched reference.**

**Step budget must be uniform.** `maxSteps` originally varied 12–25 across arms.
At those caps, 25% of `bench-selfcritique` runs were truncated mid-loop while
`bench-base` never reached its cap — systematically penalising the most
step-hungry technique. All arms now share `maxSteps: 40`; truncation is zero
everywhere, and `AgentPipeline` sets `truncated: true` on any run that hits it.

**`temperature: 0` does not give determinism.** Two independent runs of an
identical `bench-base` configuration produced **0 of 40 byte-identical
documents**, identical judge scores on only 11/40 tasks, and differed by +3
compiles and +0.72 judge — from nothing. The measured noise floor is **SD 3.65**
on per-task judge difference (SE 0.58 at n=40), giving a pure-noise permutation
p of 0.238. Minimum detectable judge effect at 80% power: 1.62 at n=40, 0.83 at
n=150.

Consequently, **all judge-score differences reported in earlier drafts of this
experiment were within noise and have been withdrawn.** The error-count effect
survives because it is an order of magnitude larger than this floor and
replicates independently in both buckets.

**Data integrity.** An upstream API outage mid-run caused 1050 rows to be written
as `pipeline-error` while the harness still exited 0 with correct row counts —
a complete-looking but worthless result set. All affected arms were re-run. Every
figure above comes from 1330 rows with zero `pipeline-error` or `harness-error`
entries.

## 6. Limitations

- Single generation model (`deepseek-v4-flash`). Effects may not transfer across
  model scales or families.
- Single judge model, no ensemble; the judge itself is a stochastic LLM.
- One run per arm. The noise floor is estimated from one accidental replication
  of one arm, not measured per-arm.
- The Simple bucket (n=250) was not run: the baseline is at ceiling there and it
  cannot discriminate.
- `withAllowedTools()` injects tool descriptions into the system prompt, so
  "prompt effect" and "tool effect" are not fully separable — an agent holding
  `compile_and_check` is told so in two places.

## 7. Reproducing

```bash
# baseline (temperature-matched)
node app/js/benchmark/cli.mjs run --pipeline direct-llm --dataset texpert \
  --difficulty Hard --temperature 0 --batch-size 8 \
  --judge-model '@deepseek/deepseek-v4-pro' \
  --output app/js/benchmark/runs/hard-direct-llm-t0.jsonl

# one technique arm
node app/js/benchmark/cli.mjs run --pipeline agent --agent bench-refine \
  --dataset texpert --difficulty Hard --batch-size 8 \
  --judge-model '@deepseek/deepseek-v4-pro' --user-id <mongo user id> \
  --output app/js/benchmark/runs/hard-bench-refine.jsonl
```

Requires the full dev stack (`bin/up` + `bin/dev web llm-agent document-updater`).
Raw rows are in `services/llm-agent/app/js/benchmark/runs/{hard,avg}-*.jsonl`;
runs made under the earlier varied step budgets are kept in
`runs/archive-varied-maxsteps/` as evidence for the budget confound.

## 8. Next

- **OP2b (RAG)** is the remaining unbuilt objective.
- Replicate 2–3 runs per arm to measure the noise floor directly rather than
  inferring it, and report effects against measured within-config variance.
- A weaker generation model would open headroom on compile rate, which is
  currently ceiling-bound in both buckets.
