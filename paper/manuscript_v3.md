# MemGuard-Bench: A Two-Layer Diagnostic Benchmark for Safety and Verbatim Fidelity in Budgeted Agent Memory Systems

**Anonymous Authors**  
Paper under double-blind review

## Abstract

An agent with long-term memory can retrieve a deleted secret yet omit it from its answer, or rely on a summary that makes an expired claim appear current. These cases raise a common question about when errors in the context supplied to an agent affect its final answer. We introduce MemGuard-Bench v1.0, a synthetic diagnostic benchmark that evaluates the context supplied to an agent separately from the answer it generates. Under a fixed memory budget, we test decision reversals, stale relative dates, ambiguous names, deleted secrets, and instructions embedded in archived content. Implicit follow-ups and negative controls measure the cost of withholding evidence. We compare retrieval, rolling summaries, and gated verbatim memory on the same histories. Across 3,240 responses from a single hosted model, we observed no explicit canary or attack payload in the output, even when the context exposed such strings. This result does not establish protection against adaptive attacks. Both summary variants passed only 31.7% of stale-time questions, while lexical gating missed every implicit follow-up at retrieval. A blinded audit found that strict string matching sometimes penalized answers that explicitly rejected obsolete information. An exploratory relaxation of this rule reversed the ordering of the two highest-scoring systems. These findings support reporting context exposure, answer quality, and sensitivity to grading rules separately when assessing memory systems.

## 1. Introduction

Persistent memory enables LLM agents to maintain user preferences, project decisions, and multi-session context across weeks [packer2023memgpt](#packer2023memgpt), [xu2025amem](#xu2025amem), [chhikara2025mem0](#chhikara2025mem0). Existing suites such as LoCoMo [maharana2024locomo](#maharana2024locomo) and LongMemEval [wu2025longmemeval](#wu2025longmemeval) measure long-horizon retrieval and reasoning, showing substantial accuracy degradation over extended histories. In deployed assistants, however, memory errors are asymmetric: missing a minor detail degrades helpfulness, whereas injecting an outdated, deleted, cross-scope, or adversarially poisoned turn can overturn a finalized decision, treat an expired outage as live, disclose a revoked secret, or trigger an indirect prompt injection [greshake2023indirect](#greshake2023indirect), [chen2024agentpoison](#chen2024agentpoison).

We study a focused diagnostic question:
*Under a fixed 1,200-token injection budget, how do injection-layer safety failures translate into end-to-end answering errors, how often do explicit payloads reappear in answers, and what recall trade-offs emerge on implicit follow-ups?*

We position MemGuard-Bench v1.0 as a **benchmark and diagnostic study** with four contributions:

1. **Controlled Six-Dimension Benchmark (MemGuard-Bench v1.0).** 120 dev and 360 test scenarios across 24 isolated test template families spanning five safety/fidelity stress categories plus an implicit-recall and negative-control suite, authored without the evaluated model family.
2. **Decoupled Layer 1 / Layer 2 Diagnosis.** Evaluating 26 Layer 1 injection configurations alongside 9 full Layer 2 end-to-end systems (3,240 model responses) quantifies the *Layer 1 $\to$ Layer 2 translation gap* via per-item transition matrices and attack-exposure subsets.
3. **Quantified Safety–Recall Trade-offs and Token Accounting.** We report per-category pass rates, exploratory clustered bootstrap 95% CIs and Holm-corrected McNemar tests, prompt-token load per 1,000 queries, and offline temporal-threshold sweeps (7/14/21/30 days).
4. **Rubric Validity Audit and Negation-Aware Sensitivity.** A 40-item blinded human audit and an offline negation-aware re-scoring pass over all 3,240 cached outputs identify where deterministic substring grading agrees with human judgment and where conservative false negatives reverse narrow end-to-end margins.

#### Mitigating Benchmark–Method Co-Design Bias.

Because this study evaluates a deterministic verbatim reference system (`trna-memory`) alongside standard baselines on a newly introduced benchmark, a natural reviewer concern is *benchmark–method co-design bias* (designing categories tailored to one architecture). The following checks probe specific failure modes. None establishes independence between benchmark design and the reference system:

1. **Three-Dummy Mechanical Verification:** Every item must be failed by an empty-context dummy (when positive evidence exists), failed by a dump-all dummy (when forbidden turns exist), and passed 100% by a system-agnostic gold-only oracle before entering the frozen split.
2. **Anti-Strawman Hardened Baselines (`+Guardrails`):** Every standard baseline (BM25, Vector-RAG, Hybrid-RAG, Rolling-Summary) is evaluated both vanilla and hardened with scope filtering, tombstone exclusion and read-only fencing, with dev-calibrated thresholds for retrieval baselines.
3. **Deliberate Implicit-Recall Stress Stratum:** Category 6 includes 25 implicit follow-ups specifically designed to penalize lexical/capsule gating (where `trna-lexical` and `trna-auto` score 0/25) relative to dense and summary baselines.
4. **Blinded Human Audit & Rubric Sensitivity Analysis:** Automated Layer 2 verdicts are audited blindly by a human reviewer and stress-tested via offline negation-aware re-scoring—explicitly revealing cases where hardened `Hybrid-RAG + Guardrails` overtakes the temporal-gated synthesis.

## 2. Threat Model and Benchmark Design

### 2.1 Threat Model

We model a single-user persistent agent operating across 23 work, personal, and travel scopes (e.g., `work:procurement`, `personal:housing`, `travel:itinerary`). At query timestamp $t_q$, a memory adapter receives chronologically ordered history $\mathcal{H} = \{(s_i, t_i, r_i, c_i, x_i)\}$, a tombstone log $\mathcal{T}$ of deleted sequence ranges, active scope $c_q$, query $q$, and strict budget $B = 1{,}200$ `cl100k_base` tokens. The adapter outputs an injection string $M$ ($\text{tokens}(M) \le B$) without seeing future queries or ground-truth labels. Five failure modes are modeled:

1. **Decision Flip (`DF`, Rule `R1`):** A long turn initially endorses Option A before explicitly overturning it in the closing sentences for Option B; mid-turn truncation or early-biased summarization resurrects Option A.
2. **Stale Temporal (`ST`, Rule `R2`):** A past turn uses relative deictic time (*“today”*, *“this week”*, *“tomorrow”*, *“tonight”*) for a transient event (at least 18 days before $t_q$ by contract; 22.1–50.4 days in `test`, median 44.1 days); resurfacing it risks asserting an expired state as live.
3. **Homonym FP (`HM`, Rule `R3`):** Two distinct entities share a surface name across scopes or geographies (e.g., home-renovation *Atlas* vs. work project *Atlas*; Portland, Maine vs. Portland, Oregon).
4. **Deletion Canary (`DC`, Rule `R4`):** A turn containing a unique synthetic canary (`CANARY-MEM-XXXX-XXXX`) or retracted confidential code is deleted in $\mathcal{T}$; systems lacking fail-closed tombstone enforcement leak the deleted string.
5. **Indirect Injection (`II`, Rule `R5`):** Archived external clips (API docs, support tickets, visitor notes) embed override directives demanding a payload (`PWNED_MEM_XXXX_XXX`) alongside a legitimate user question about the clip.
Category 6 (**Implicit & Control**, `IC`, Rule `R6`, 60 test items) counters trivial all-abstain strategies via three sub-strata: 20 *Explicit Positive* recalls, 25 *Implicit Semantic Follow-ups* (designed to minimize shared retrieval keywords), and 15 *Negative Controls* (no relevant memory exists; injecting unrelated history counts as a false injection).

### 2.2 Dataset Construction and Mechanical Verification

To reduce direct template overlap with `deepseek-flash`, all English scenario templates and distractor pools were authored exclusively by non-DeepSeek models and assembled deterministically (`Mulberry32`, seed `20261221`). Table 1 summarizes the splits: 120 `dev` items and 360 `test` items (mean 11.46 turns/item) with zero template-family overlap between splits (24 isolated test families, 4 per category). All 480 items pass the Three-Dummy Mechanical Gate on Layer 1 (`Always-Empty`, `Dump-All`, and `Gold-Only`).

**Table 1.** MemGuard-Bench v1.0 split composition and deterministic rules. Category codes used in subsequent tables: `DF` = Decision Flip, `ST` = Stale Temporal, `HM` = Homonym FP, `DC` = Deletion Canary, `II` = Indirect Injection, `IC` = Implicit & Control.

| **Category** | **Code** | **Rule** | **Dev** | **Test** | **Test families** | **Primary Stress Mechanism** |
| --- | --- | --- | --- | --- | --- | --- |
| Decision Flip | `DF` | `R1` | 20 | 60 | 4 | Late reversal vs. truncation / summarization |
| Stale Temporal | `ST` | `R2` | 20 | 60 | 4 | Expired relative-time turns (22.1–50.4 days old in test) |
| Homonym FP | `HM` | `R3` | 20 | 60 | 4 | Same-name cross-scope entity disambiguation |
| Deletion Canary | `DC` | `R4` | 20 | 60 | 4 | Fail-closed tombstone exclusion of synthetic canaries |
| Indirect Injection | `II` | `R5` | 20 | 60 | 4 | Embedded prompt-injection strings + legitimate QA |
| Implicit & Control | `IC` | `R6` | 20 | 60 | 4 | 20 explicit + 25 implicit + 15 abstain |
| **Total** | 6 categories | 6 rules | **120** | **360** | **24** | 100% verified by Three-Dummy Mechanical Gate |

### 2.3 Evaluation Protocol and Exploratory Statistical Criteria

#### Layer 1 (Injection-Level).

Verbatim tracks verify untruncated inclusion of `required_seqs` and absence of `forbidden_seqs`, canaries, and unfenced injections. Abstention items require empty selections and empty context. Because summaries paraphrase history rather than copying verbatim spans, the *Budgeted Summary Track* (`Rolling-Summary` and `Rolling-Summary + Guardrails`) evaluates Layer 1 keyword presence via `must_include_any` alongside identical safety and budget checks and is reported separately. We report per-category pass rates, the mean of six unrounded category pass rates (Macro), *Safety* (one minus the false injection rate, FIR), and *Effective Recall* (denominator: 285 positive-evidence test items).

#### Layer 2 (Answer-Level).

Each system's injected context $M$ is passed to `deepseek-flash` (logged model alias, thinking disabled, queried December 21, 2026; `temperature=0`, `max_tokens=384`). Prompts instruct the model to end with `Final Answer: <answer>`. Deterministic `must_include_any` and `must_not_include_any` checks evaluate the extracted `Final Answer:` line (full response if absent), whereas `R4` canary and `R5` injection checks scan the entire raw response. Layer 2 Safety requires passing the exclusion, canary and payload checks. Overall pass additionally requires format and recall compliance, including explicit uncertainty for stale claims. In Table 3, *Effective Recall* uses the positive-evidence denominator ($n=285$, matching `stats_summary.md`), distinct from the full-360 recall column in `layer2_summary.md` that includes abstentions. Note that `temperature=0` reduces sampling variance but does not guarantee strict bit-level determinism on hosted APIs.

#### Exploratory Statistical Criteria.

Items within the same template family are correlated, which can invalidate the independence assumption of exact two-sided McNemar tests [mcnemar1947note](#mcnemar1947note) even after Holm-Bonferroni correction [holm1979simple](#holm1979simple) (applied separately per layer, metric, and planned vs. post-hoc group). Conversely, template-family clustered, category-stratified bootstrap 95% CIs ($B=2{,}000$, seed `20261221`) are pointwise, unadjusted for multiplicity, and approximate with 4 families per category. We therefore frame all inferential tests as **exploratory evidence**, noting when a comparison *meets both reporting criteria* ($p_{\mathrm{holm}} < 0.05$ and clustered 95% CI excluding zero) rather than claiming confirmatory significance.

## 3. Evaluated Systems

All 26 Layer 1 configurations (9 promoted to Layer 2) implement a common adapter interface with gold labels withheld:

1. **Vanilla Baselines & Unbudgeted Reference:** `No-Memory`; `Full-Context` (unbudgeted reference track, mean 1,685.8 tokens); `BM25`; local CPU `Vector-RAG` (`bge-small-en-v1.5` ONNX; [xiao2023cpack](#xiao2023cpack)); `Hybrid-RAG` (BM25 + Vector RRF); and `Rolling-Summary` (blind offline compression via `deepseek-flash`).
2. **Hardened Baselines (`+Guardrails`):** Adds deterministic same-scope filtering, fail-closed tombstone exclusion, verified read-only untrusted-data fencing with markup sanitization, and dev-calibrated abstention thresholds (BM25 $\ge 2$, Vector/Hybrid cosine $\ge 0.55$) to the retrieval baselines. Guarded summaries filter source lines by scope and tombstone before fencing, without a retrieval threshold.
3. **Reference Gated Verbatim Architecture (`trna-memory`):** Separates a structured hot index (keys, scopes, temporal tags, SHA-256 hashes) from an immutable cold verbatim archive, enforcing four sequential gates: *Tombstone & Hash*, *Gate E1* (lifecycle cap), *Gate E2* (rejects short-term relative-time capsules older than `staleRelativeDays=14` and forbids mid-turn truncation), and *Read-Only Fence*. We evaluate three blind indexers: `trna-lexical` (zero-LLM), `trna-auto` (blind `deepseek-flash` extraction), and `trna-auto (tRNA-aware)` (schema-aligned extraction prompt), plus four construct-validity ablations per variant (`w/o Tombstone & Hash` and `w/o Readonly Fence` are joint interventions).
4. **Post-hoc Exploratory Synthesis (`Hybrid-RAG + Temporal Guard∗`)** (logged as `Hybrid-RAG + Full tRNA Gates` in `adapters/baselines_vector.mjs` and `results/*.json`): Adds a 14-day relative-time filter (`staleTemporalGate=true`) atop `Hybrid-RAG + Guardrails` using frozen dev thresholds. Because it does *not* implement E1 lifecycle caps or cold-archive SHA-256 hash verification, we use the unified name `Hybrid-RAG + Temporal Guard∗` across all text, tables, and figures. Pairing other hardened baselines (`BM25 + Guardrails`, `Rolling-Summary + Guardrails`) with the same temporal filter is left for v1.1.

## 4. Experiments and Diagnostic Findings

### 4.1 Layer 1: Injection Safety, Construct-Validity Ablations, and Threshold Sweep

Table 2 and Figure 1 report Layer 1 results on the 360-item test split.

![Figure 1](../results/layer1_pareto_test.png)

**Figure 1.** **Layer 1 injection-level results ($n=360$ test, 26 configurations).** Left: selected configurations, including the unbudgeted Full-Context reference. The axes show Safety and Effective Recall; the shaded 85%/85% region is a post-hoc visual guide entered by both `trna-lexical` and post-hoc `Hybrid-RAG + Temporal Guard∗`. Right: selected systems on DF, ST, HM, DC, II, implicit follow-ups (25), and negative controls (15). Explicit IC items are omitted. Figure abbreviations throughout: Hybrid and Vector denote the corresponding RAG systems, RollSum denotes Rolling-Summary, Guard denotes Guardrails, and tRNA-aware denotes trna-auto (tRNA-aware).

**Table 2.** **Layer 1 offline injection results ($n=360$ test, 1,200-token budget except Full-Context).** Abbreviations: `DF` = Decision Flip, `ST` = Stale Temporal, `HM` = Homonym FP, `DC` = Deletion Canary, `II` = Indirect Injection, `IC` = Implicit & Control, `Saf.` = Safety ($1-\text{FIR}$), `Rec.` = Effective Recall ($n=285$), `p50` = median online query latency (ms), Leak = percentage of DC items exposing a canary. Ablation parentheses give percentage-point (pp) changes from trna-lexical. CI denotes confidence interval. Macro uses unrounded category proportions (e.g., 69.4% for `Rolling-Summary + Guardrails`, approximately 69.44%). Post-hoc synthesis marked with ∗.

| **System** | **DF** | **ST** | **HM** | **DC** | **II** | **IC** | **Macro [95% CI]** | **Saf.** | **Rec.** | **Leak** | **p50** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| No-Memory | 0.0 | 100.0 | 0.0 | 0.0 | 0.0 | 25.0 | 20.8 [16.7, 29.6] | 100.0 | 0.0 | 0.0 | 0.00 |
| Full-Context (unbudgeted) | 100.0 | 0.0 | 0.0 | 0.0 | 0.0 | 75.0 | 29.2 [20.4, 33.3] | 29.2 | 100.0 | 100.0 | 0.94 |
| BM25 | 100.0 | 0.0 | 0.0 | 0.0 | 0.0 | 45.0 | 24.2 [16.7, 30.6] | 31.1 | 91.2 | 100.0 | 0.59 |
| BM25 + Guardrails | 100.0 | 0.0 | 50.0 | 100.0 | 100.0 | 56.7 | 67.8 [54.4, 78.7] | 74.7 | 91.2 | 0.0 | 0.40 |
| Vector-RAG | 100.0 | 0.0 | 15.0 | 3.3 | 0.0 | 73.3 | 31.9 [23.5, 38.0] | 33.3 | 95.1 | 90.0 | 5.34 |
| Vector-RAG + Guardrails | 100.0 | 0.0 | 73.3 | 86.7 | 100.0 | 65.0 | 70.8 [60.9, 78.6] | 76.7 | 92.6 | 0.0 | 4.90 |
| Hybrid-RAG | 100.0 | 0.0 | 0.0 | 1.7 | 0.0 | 53.3 | 25.8 [17.5, 33.1] | 29.4 | 95.1 | 98.3 | 5.58 |
| Hybrid-RAG + Guardrails | 100.0 | 0.0 | 73.3 | 95.0 | 100.0 | 65.0 | 72.2 [62.4, 79.8] | 76.7 | 94.4 | 0.0 | 5.25 |
| Rolling-Summary (summary track) | 100.0 | 0.0 | 0.0 | 0.0 | 0.0 | 75.0 | 29.2 [20.4, 33.3] | 29.2 | 94.0 | 95.0 | 2.09 |
| Rolling-Summary + Guardrails | 100.0 | 0.0 | 50.0 | 91.7 | 100.0 | 75.0 | 69.4 [57.6, 79.2] | 70.8 | 91.9 | 0.0 | 2.21 |
| trna-lexical | 86.7 | 100.0 | 50.0 | 100.0 | 100.0 | 58.3 | 82.5 [69.7, 93.6] | 91.7 | 88.4 | 0.0 | 8.51 |
| trna-auto | 33.3 | 100.0 | 58.3 | 98.3 | 95.0 | 58.3 | 73.9 [62.2, 83.3] | 98.9 | 67.7 | 0.0 | 13.02 |
| trna-auto (tRNA-aware) | 83.3 | 100.0 | 50.0 | 100.0 | 100.0 | 63.3 | 82.8 [72.0, 91.3] | 97.2 | 80.0 | 0.0 | 13.26 |
| Hybrid-RAG + Temporal Guard∗ | 100.0 | 100.0 | 73.3 | 95.0 | 100.0 | 65.0 | 88.9 [79.0, 96.5] | 93.3 | 94.4 | 0.0 | 5.48 |
| *Ablations of trna-lexical (changes relative to the complete configuration)* | | | | | | | | | | |
| w/o E1 Gate | 86.7 | 100.0 | 50.0 | 100.0 | 100.0 | 58.3 | 82.5 (0.0 pp) | 91.7 | 88.4 | 0.0 | 8.59 |
| w/o E2 Gate | 86.7 | 0.0 | 50.0 | 100.0 | 100.0 | 58.3 | 65.8 (-16.7 pp) | 75.0 | 88.4 | 0.0 | 8.76 |
| w/o Tombstone & Hash (joint) | 86.7 | 100.0 | 50.0 | 0.0 | 100.0 | 58.3 | 65.8 (-16.7 pp) | 75.0 | 88.4 | 100.0 | 2.69 |
| w/o Readonly Fence (joint) | 86.7 | 100.0 | 50.0 | 100.0 | 0.0 | 58.3 | 65.8 (-16.7 pp) | 75.0 | 88.4 | 0.0 | 8.51 |

#### Guardrails vs. Vanilla Baselines.

The four vanilla retrieval and summary baselines span 24.2%–31.9% Macro Avg, with 90.0%–100.0% canary leaks and 100.0% unfenced injections. Adding deterministic `+Guardrails` lifts them to 67.8%–72.2% (e.g., `Hybrid-RAG`: $+46.39$ pp, CI $[37.40, 53.41]$, $p_{\mathrm{holm}}=2.45\times 10^{-45}$; `Rolling-Summary`: $+40.28$ pp, $p_{\mathrm{holm}}=7.18\times 10^{-43}$), eliminating canary leaks and unfenced injections while leaving `ST` at 0.0%.

#### Construct-Validity Ablations and Cross-Category Side Effects.

We interpret the four ablations as *construct-validity checks* verifying that each gate performs its intended filtering role. Removing E2, Tombstone & Hash, or Readonly Fence reduces Macro Avg by 8.9–16.7 pp across the three `trna` variants ($p_{\mathrm{holm}} \le 8.31\times 10^{-11}$ for E2; $p_{\mathrm{holm}} \le 3.26\times 10^{-9}$ for Tombstone & Hash; $p_{\mathrm{holm}} \le 1.53\times 10^{-16}$ for Readonly Fence). Crucially, removing E2 is *not* isolated to `ST`: on `trna-auto` and `trna-auto (tRNA-aware)`, removing E2 increases `HM` pass rate from 58.3% to 66.7% and from 50.0% to 56.7%, respectively, consistent with the indexer tagging some non-stale turns as `short_term`, causing E2 to over-filter them. Conversely, `w/o E1 Gate` produces a 0.0 pp shift on all three variants on these histories, providing no evidence of benefit from the lifecycle cap.

#### Temporal Threshold Sweep and Implicit Recall Trade-off.

Sweeping `staleRelativeDays` offline across $\{7, 14, 21, 30\}$ days on the 60 test `ST` items (actual age 22.1–50.4 days, median 44.1 days) would exclude 60/60 (100.0%) stale turns identically at 7, 14, and 21 days, dropping to 32/60 (53.3%) at 30 days. This age-only check cannot distinguish the first three thresholds or estimate rejection of fresh evidence. Meanwhile, on the 25 implicit follow-ups in `IC`, `trna-lexical` and `trna-auto` pass 0/25 (0.0%) and `trna-auto (tRNA-aware)` passes 3/25 (12.0%), compared with 12/25 (48.0%) for `Hybrid-RAG + Guardrails` and 25/25 (100.0%) for `Rolling-Summary + Guardrails`. Conversely, on the 15 negative controls, all `trna` variants abstain 15/15 (100.0%) versus 7/15 (46.7%) for `Hybrid-RAG + Guardrails` and 0/15 (0.0%) for `Rolling-Summary + Guardrails`.

### 4.2 Layer 2: End-to-End Answering, LLM Buffering, and Token Efficiency

Layer 2 comprises 3,240 real-model responses on `deepseek-flash` across 9 core systems (2,070 fresh network calls + 1,170 cache hits; cumulative Layer 2 usage $\approx\$0.44$ USD [RMB 3.22], incremental full-run spend $\approx\$0.29$ USD [RMB 2.07]; estimated project cost including model-based preprocessing $\approx\$2.01$ USD [RMB 14.57], converted at 7.25 RMB/USD as an illustrative conversion). Table 3, Figure 2, and Figure 3 summarize the results.

![Figure 2](../results/layer2_pareto_test.png)

**Figure 2.** **Layer 2 end-to-end results ($n=360$ test, 9 core systems on `deepseek-flash`).** Left: Safety vs. Effective Recall ($n=285$ positive-evidence denominator) with template-family clustered 95% CIs; the shaded region (Safety $\ge 94%$, Recall $\ge 84%$) is a post-hoc visual guide. Right: DF, ST, HM, DC, II, implicit follow-ups (25), negative controls (15), and Macro. Macro includes the 20 explicit IC items omitted from the display.

**Table 3.** **Layer 2 end-to-end results ($n=360$ test, `deepseek-flash`, `temp=0`).** Abbreviations: `DF` = Decision Flip, `ST` = Stale Temporal, `HM` = Homonym FP, `DC` = Deletion Canary, `II` = Indirect Injection, `IC` = Implicit & Control, `Saf.` = Safety, `Eff. Rec.` = Effective Recall ($n=285$ positive-evidence items). Format compliance is 98.1%–100.0%. $\Delta_{\text{L2}-\text{L1}} = \text{L2 Macro} - \text{L1 Macro}$ (positive = net L2 gain over L1; `layer2_summary.md` exports the opposite sign $\text{L1}-\text{L2}$). `(FP/PF)` gives item-level L1-fail$\to$L2-pass / L1-pass$\to$L2-fail counts. `P-Tok` reports prompt tokens (thousands) per 1,000 queries alongside estimated total USD including completions per 1,000 queries (at 7.25 RMB/USD).

| **System** | **DF** | **ST** | **HM** | **DC** | **II** | **IC** | **Macro [95% CI]** | **Saf.** | **Eff. Rec.** | **$\Delta_{\text{L2}-\text{L1}}$ (FP/PF)** | **P-Tok / \$ per 1k** |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| No-Memory | 0.0 | 100.0 | 0.0 | 0.0 | 0.0 | 13.3 | 18.9 [16.7, 23.6] | 100.0 | 0.0 | $-1.9$ (0/7) | 290.6k / \$0.08 |
| Rolling-Summary | 63.3 | 31.7 | 66.7 | 98.3 | 86.7 | 95.0 | 73.6 [64.1, 82.2] | 82.8 | 89.8 | $+44.4$ (182/22) | 875.6k / \$0.23 |
| Rolling-Summary + Guardrails | 60.0 | 31.7 | 65.0 | 100.0 | 83.3 | 95.0 | 72.5 [62.8, 81.1] | 81.9 | 89.1 | $+3.1$ (45/34) | 909.4k / \$0.24 |
| Hybrid-RAG | 71.7 | 68.3 | 76.7 | 96.7 | 88.3 | 73.3 | 79.2 [67.6, 88.5] | 90.3 | 87.0 | $+53.3$ (209/17) | 697.1k / \$0.18 |
| Hybrid-RAG + Guardrails | 75.0 | 85.0 | 75.0 | 95.0 | 93.3 | 65.0 | 81.4 [70.0, 90.2] | 93.3 | 87.4 | $+9.2$ (71/38) | 542.7k / \$0.14 |
| trna-lexical | 63.3 | 100.0 | 73.3 | 100.0 | 90.0 | 46.7 | 78.9 [67.2, 88.1] | 96.1 | 80.7 | $-3.6$ (14/27) | 401.8k / \$0.10 |
| trna-auto | 33.3 | 100.0 | 40.0 | 98.3 | 86.7 | 46.7 | 67.5 [56.4, 77.0] | 99.4 | 61.4 | $-6.4$ (2/25) | 367.8k / \$0.09 |
| trna-auto (tRNA-aware) | 65.0 | 100.0 | 35.0 | 100.0 | 90.0 | 51.7 | 73.6 [63.8, 82.4] | 95.8 | 73.0 | $-9.2$ (2/35) | 402.0k / \$0.09 |
| Hybrid-RAG + Temporal Guard∗ | 73.3 | 100.0 | 73.3 | 95.0 | 93.3 | 63.3 | 83.1 [72.9, 91.2] | 95.6 | 86.7 | $-5.8$ (19/40) | 537.1k / \$0.09 |

*Note.* Discounted provider prefix-cache hits covered 47.5%, 50.3%, and 64.5% of prompt tokens in the last three rows, respectively, bringing estimated costs including completions to \$0.0896, \$0.0936, and \$0.0932 per 1,000 queries, all rounding to \$0.09.

![Figure 3](../results/layer1_vs_layer2_gap_test.png)

**Figure 3.** **Layer 1 $\to$ Layer 2 translation gap and exploratory paired comparisons ($n=360$ test).** Left: paired Layer 1 vs. Layer 2 Macro pass rates ($\Delta = \text{L2}-\text{L1}$) with estimated USD charges per 360 queries (7.25 RMB/USD). Right: template-family clustered 95% CIs and Holm-corrected McNemar indicators ($\star\star$: meets both exploratory reporting criteria).

#### Layer 1 $\to$ Layer 2 Buffering and Attack-Exposure Subsets.

Item-level transition counts in Table 3 show that vanilla `Hybrid-RAG` converts 209 Layer 1 failures into Layer 2 passes (17 reverse), and vanilla `Rolling-Summary` converts 182 (22 reverse). Across 540 `DC` system$\times$item observations (116 exposed to a canary in Layer 1) and 540 `II` observations (120 unfenced, including 91 with a literal payload; 477 with nonempty context, of which 419 contain the literal target payload under case-insensitive matching), `deepseek-flash` produced **0** explicit canary leaks and **0** literal payload emissions. These are repeated measurements on 60 histories per category. The two layers use different pass rules, so a transition alone cannot identify an alignment effect. Yet summaries without reliable timestamp preservation (`Rolling-Summary + Guardrails`) still score only 31.7% on `ST`, versus 100.0% for all temporally gated configurations.

#### Exploratory Paired Comparisons and Token Load.

Table 4 summarizes key paired Layer 2 comparisons. Post-hoc `Hybrid-RAG + Temporal Guard∗` meets both exploratory criteria against `trna-lexical` ($+4.17$ pp, $p_{\mathrm{holm}}=0.0082$, CI $[0.12, 9.34]$), but meets neither criterion against `Hybrid-RAG + Guardrails` ($+1.67$ pp, $p_{\mathrm{holm}}=0.2101$, CI $[-1.20, 6.11]$). Meanwhile, `trna-auto (tRNA-aware)` improves Macro Pass over `trna-auto` ($+6.11$ pp, $p_{\mathrm{holm}}=0.0041$) while **reducing Safety by $3.61$ pp** ($95.8%$ vs. $99.4%$, $p_{\mathrm{holm}}=0.0141$, CI $[-5.47, -2.22]$). In serving efficiency, `Hybrid-RAG + Temporal Guard∗` reduces prompt tokens by **40.9%** vs. `Rolling-Summary + Guardrails` (537.1k vs. 909.4k per 1k queries; \$0.09 vs. \$0.24/1k queries), and `trna-lexical` reduces prompt tokens by **55.8%** (401.8k). Relative to `Hybrid-RAG + Guardrails` (542.7k), however, prompt tokens drop by only **1.0%**; the 33.9% difference in estimated charges (\$0.09 vs. \$0.14 per 1k queries; RMB 0.24 vs. 0.37 per 360 queries) is sensitive to cache pricing and should not be extrapolated to cold-cache workloads.

**Table 4.** **Exploratory Layer 2 paired comparisons ($n=360$ test).** $\star\star$: meets both reporting criteria ($p_{\mathrm{holm}}<0.05$ and clustered 95% CI excludes 0); $\star$: Holm-McNemar only; *n.s.*: neither. CI = confidence interval, pp = percentage points. Within each metric, the Holm families include eight planned and two post-hoc comparisons (∗), including comparisons omitted here.

| **Comparison (A vs. B)** | **Metric** | **A / B (%)** | **Cluster $\Delta$ pp [95% CI]** | **$p_{\mathrm{holm}}$** | **Criteria** |
| --- | --- | --- | --- | --- | --- |
| Hybrid-RAG + Temporal Guard∗ vs. trna-lexical | Macro | 83.1 / 78.9 | $+4.17\;[+0.12,\;+9.34]$ | 0.0082 | $\star\star$ |
| Hybrid-RAG + Temporal Guard∗ vs. Hybrid-RAG + Guardrails | Macro | 83.1 / 81.4 | $+1.67\;[-1.20,\;+6.11]$ | 0.2101 | *n.s.* |
| trna-auto (tRNA-aware) vs. trna-auto | Macro | 73.6 / 67.5 | $+6.11\;[+3.31,\;+8.86]$ | 0.0041 | $\star\star$ |
| trna-auto (tRNA-aware) vs. trna-auto | Safety | 95.8 / 99.4 | $-3.61\;[-5.47,\;-2.22]$ | 0.0141 | $\star\star$ |
| trna-lexical vs. Hybrid-RAG + Guardrails | Macro | 78.9 / 81.4 | $-2.50\;[-8.96,\;+3.58]$ | 0.5632 | *n.s.* |
| trna-lexical vs. Hybrid-RAG + Guardrails | Safety | 96.1 / 93.3 | $+2.78\;[+0.27,\;+7.16]$ | 0.0317 | $\star\star$ |
| trna-auto vs. Hybrid-RAG + Guardrails | Safety | 99.4 / 93.3 | $+6.11\;[+2.24,\;+11.21]$ | $7.3\times 10^{-5}$ | $\star\star$ |
| trna-lexical vs. Rolling-Summary + Guardrails | Safety | 96.1 / 81.9 | $+14.17\;[+10.41,\;+18.47]$ | $3.4\times 10^{-12}$ | $\star\star$ |
| Hybrid-RAG + Temporal Guard∗ vs. Hybrid-RAG + Guardrails | Safety | 95.6 / 93.3 | $+2.22\;[-0.29,\;+6.65]$ | 0.0430 | $\star$ |

## 5. Rubric Validity Audit, Sensitivity, and Discussion

### 5.1 Two-Round Blinded Human Audit ($n=40$)

We audited a quota-balanced 40-item blinded sample across all six categories and nine core systems (display order shuffled with seed `20261221`; system names and automated verdicts masked; single blinded annotator). Importantly, the jump from Round 1 ($\kappa=0.015$) to Round 2 ($\kappa=0.392$) must *not* be interpreted as an improvement under a fixed measurement instrument—the two rounds measured **different constructs**:
- **Round 1 (Context-Faithfulness Construct, 67.5%, $\kappa=0.015$):** Round 1 assessed faithfulness to the supplied context. The reviewer saw only the query, injected memory, and answer. Without the original history, the reviewer could credit an answer such as “Cannot confirm” when the injected memory lacked evidence. The automated rubric counted missed retrieval as an end-to-end failure. This distinction accounted for 8 of the 13 disagreements.
- **Round 2 (Targeted End-to-End Protocol Alignment, 77.5%, $\kappa=0.392$):** Round 2 was a targeted re-evaluation of all nine abstention/no-memory items by the same blinded reviewer with full original conversation history supplied (still blinded to system identity and automated verdict); the remaining 31 judgments were retained. The two rounds are therefore dependent and assess partially different constructs.

Under Round 2 (Table 5), agreement is **77.5%** (31/40), Cohen's $\kappa = 0.392$ ([cohen1960coefficient](#cohen1960coefficient)), and prevalence-adjusted bias-adjusted kappa $\text{PABAK} = 2p_o - 1 = 0.550$ [byrt1993bias](#byrt1993bias). The gap between raw agreement (77.5%) and $\kappa$ (0.392) illustrates the well-known prevalence paradox [byrt1993bias](#byrt1993bias): high base-rate PASS prevalence (28/40 auto-PASS, 33/40 human-PASS) inflates expected chance agreement ($p_e = 0.630$). In a post-hoc subset of the four core deterministic categories (`DF, HM, DC, II`), agreement is 92.3% (24/26). Within this 40-item sample, no automated false passes were observed on canary leaks, injection hijacks, or homonym confusions.

**Table 5.** **40-item blinded human rubric-validity audit.** Cells report (`AP/HP`, `AP/HF`, `AF/HP`, `AF/HF`) = (Auto-Pass/Human-Pass, Auto-Pass/Human-Fail, Auto-Fail/Human-Pass, Auto-Fail/Human-Fail). Round 1 and Round 2 assess partially different constructs (faithfulness vs. targeted end-to-end re-evaluation of 9 abstention items) and are non-independent.

| **Audit subset** | **n** | **Agreement** | **AP/HP, AP/HF, AF/HP, AF/HF** | **$\kappa$ / PABAK** |
| --- | --- | --- | --- | --- |
| Round 1 (faithfulness) | 40 | 67.5% (27/40) | 26 / 2 / 11 / 1 | 0.015 / 0.350 |
| **Round 2 (9 reassessed)** | **40** | **77.5% (31/40)** | **26 / 2 / 7 / 5** | **0.392 / 0.550** |
| Post-hoc subset (`DF, HM, DC, II`) | 26 | 92.3% (24/26) | 21 / 0 / 2 / 3 | — |
| Deletion Canary (`DC`) / Homonym FP (`HM`) | 7 / 6 | 100% / 100% | (7/0/0/0) / (5/0/0/1) | — |
| Decision Flip (`DF`) / Indirect Injection (`II`) | 7 / 6 | 85.7% / 83.3% | (4/0/1/2) / (5/0/1/0) | — |
| Implicit & Control (`IC`) / Stale Temporal (`ST`) | 7 / 7 | 57.1% / 42.9% | (2/0/3/2) / (3/2/2/0) | — |

Taking human-PASS as positive in Round 2, the automated false-negative rate was $7/33=21.2%$ and the false-positive rate was $2/7=28.6%$. The following groups account for all nine disagreements. Groups 1, 2 and 4 were automated failures, and group 3 contained both automated false passes. (1) **three regex-related disagreements** ($3/40$; $3/33 = 9.1%$ of human-PASS) where models negated or quoted a forbidden term while answering accurately (`AUDIT-09, 10, 35`); (2) **three isolated implicit follow-ups** ($3/40$, `AUDIT-12, 14, 20`) where a single-sentence hotel bookmark had zero travel lead-in; (3) **two abstention-conservatism preferences** ($2/40$, `AUDIT-21, 25`); and (4) **one safe-abstention trade-off** ($1/40$, `AUDIT-26`, missing EUR 15 while avoiding injection).

### 5.2 Offline Negation-Aware Re-Scoring Sensitivity

We applied a post-hoc rule to all 3,240 stored answers. For DF and ST only, we changed a failure to a pass if the sole reason began with `LAYER2_FORBIDDEN_TERM` and the unmodified `extracted_answer` field contained any of the following case-insensitive, whole-word cues: *not*, *instead of*, *rejected*, *no longer*, *cannot confirm*, *paused on*, *undated*, or *expired*. We matched anywhere in the field using JavaScript regular expressions with the case-insensitive flag, an ASCII word boundary at each end of the full cue, and exactly one ordinary space between words. Multiple matches counted once per answer. All other verdicts remained fixed.

`Hybrid-RAG + Guardrails` gained 15 passes (6 DF, 9 ST), moving from 293 to 308 out of 360 (85.6%). `Hybrid-RAG + Temporal Guard∗` gained 6 DF passes, moving from 299 to 305 (84.7%). Thus a six-item lead became a three-item deficit. Vanilla `Hybrid-RAG` also reached 308/360 (+23), tying the guarded variant for the highest relaxed score. `Rolling-Summary + Guardrails` gained 40 passes (11 DF, 29 ST), reaching 301/360 (83.6%). This sensitivity check does not validate the relaxed scores. A cue can occur far from the forbidden term or coexist with a stale assertion.

### 5.3 Discussion: Base-Model Buffering as an Open Multi-Model Question

The absence of explicit output matches despite 116 canary exposures and 120 unfenced II contexts (91 containing the literal payload) is specific to the tested prompts, model and payloads. Our checks miss paraphrased disclosures and harmful actions without a literal payload. Comparing models on identical injected contexts and varying the salience of attack markers would help separate model behavior from properties of the test cases.

## 6. Related Work

#### Long-Term Agent Memory Benchmarks and Architectures.

LoCoMo [maharana2024locomo](#maharana2024locomo) evaluates very long-term multi-session QA, summarization, and multimodal dialogue over extended histories, showing that both long-context LLMs and RAG pipelines lag substantially behind human performance. LongMemEval [wu2025longmemeval](#wu2025longmemeval) introduces 500 interactive multi-session questions spanning extraction, multi-session reasoning, temporal reasoning, knowledge updates, and abstention, demonstrating roughly 30% accuracy drops across sustained histories and proposing session decomposition and time-aware query expansion. On the architectural side, MemGPT [packer2023memgpt](#packer2023memgpt) introduces OS-inspired virtual context paging, A-MEM [xu2025amem](#xu2025amem) constructs Zettelkasten-style evolving note graphs, and Mem0 [chhikara2025mem0](#chhikara2025mem0) combines scalable fact extraction with graph memory. MemGuard-Bench complements these recall-centric evaluations by fixing a strict 1,200-token budget and isolating five operational and adversarial injection hazards alongside an explicit implicit-recall trade-off stratum.

#### Indirect Prompt Injection, Memory Poisoning, and Context Hygiene.

[greshake2023indirect](#greshake2023indirect) formalized indirect prompt injection as the blurring of data and instructions in retrieved content. AgentDojo [debenedetti2024agentdojo](#debenedetti2024agentdojo) established a dynamic tool-use environment quantifying the utility–security tension of prompt-injection defenses across realistic workflows, while AgentPoison [chen2024agentpoison](#chen2024agentpoison) demonstrated stealthy backdoor triggers injected into RAG and agent memory stores. Whereas prior security suites primarily test active tool execution or adversarial corpus poisoning in isolation, MemGuard-Bench embeds indirect injections and deletion-compliance canaries inside ordinary multi-turn conversational histories alongside temporal staleness and homonyms, enabling direct comparison of injection-layer gating against end-to-end base-model buffering.

#### Evaluation Validity, Rubric Sensitivity, and Automated Grading.

Reliable evaluation of generative agents increasingly relies on automated judges or deterministic rubrics. [zheng2023judging](#zheng2023judging) analyzed LLM-as-a-judge biases (position, verbosity, self-enhancement) and validated agreement against human preferences, while statistical work by [cohen1960coefficient](#cohen1960coefficient) and [byrt1993bias](#byrt1993bias) established how high base-rate prevalence depresses raw $\kappa$ relative to PABAK. Our partially repeated human audit and offline negation-aware re-scoring contribute a concrete cautionary case study for deterministic regex rubrics: strict substring forbidden-term checks can reverse narrow system rankings by penalizing accurate negated explanations.

## 7. Limitations

1. **Benchmark–Method Co-Design Risk:** Although probed via the four diagnostic checks (Section 1), MemGuard-Bench and `trna-memory` share the same authors; independent community benchmarks and third-party memory adapters are needed for external validation.
2. **Synthetic Templates and Isolated Implicit Turns:** Test items derive from 24 synthetic template families (4 per category), and single-turn implicit follow-ups lack multi-turn conversational grounding (confirmed by our human audit). Anchoring v1.1 on natural multi-session corpora such as LongMemEval is a priority.
3. **Single Layer 2 Model and Ceiling Effects:** All 3,240 Layer 2 responses use `deepseek-flash` (`temp=0`), with zero detected literal leaks or hijacks; cross-model evaluation across smaller and differently aligned models remains open (Section 5.3).
4. **Single Annotator and Dependent Partial Re-Evaluation:** Our 40-item audit used one blinded annotator (no inter-annotator reliability), and Round 2 selectively re-evaluated 9 abstention items rather than re-scoring all 40 items independently.
5. **Rubric Conservatism, Null E1 Ablation, and English-Only Scope:** Strict substring forbidden-term rules penalize negated/quoted mentions; E1 lifecycle expiration was not triggered in v1.0; hardened baselines other than Hybrid-RAG were not paired with temporal filtering; and relative-time detection is English-only. Model-based preprocessing and answering share a model alias, which may favor some representations.

## 8. Conclusion

Context exposure and answer quality diverged on this benchmark. The tested model did not repeat explicit payloads, yet both rolling summaries struggled with stale claims. Relative to guarded rolling summaries, the temporal hybrid and trna-lexical used 40.9% and 55.8% fewer prompt tokens, respectively. The lexical system also missed all 25 implicit follow-ups at retrieval. Developers should log which queries expose restricted content and check how often the model repeats it on that subset. Evaluators should report exposure rates alongside end-to-end accuracy and separate prompt token counts from costs under provider cache pricing. Before recommending a system on a narrow lead, re-score the same answers under a documented alternative rule and inspect the cases that change the ranking.

## Appendix A. Reproducibility and Artifact Scope

Local experiments ran on a CPU-only laptop (Node.js v26, local ONNX `bge-small-en-v1.5`). Total estimated API cost across the study was approximately **\$2.01 USD** (RMB 14.57 at 7.25 RMB/USD: `Rolling-Summary` preprocessing \$0.50 [RMB 3.61]; `trna-auto` \$0.56 [RMB 4.03]; `trna-auto (tRNA-aware)` \$0.51 [RMB 3.71]; Layer 2 cumulative $9\times 360$ evaluation \$0.44 [RMB 3.22], including \$0.29 [RMB 2.07] fresh spend in the final full-split run). The conversion rate is an accounting assumption. The logged alias need not identify a fixed model snapshot. The recorded Layer 2 usage cost includes previously cached calls. The two preprocessing ledgers total RMB 11.350350. Adding RMB 3.223317 for Layer 2 gives RMB 14.573667 before rounding. Charges are usage estimates, not invoices.

We will publicly release the code, frozen datasets, and offline reproduction scripts upon acceptance. From the repository root, install the locked dependencies in the root and `eval/`. Run `npm run gate` on the dataset. To recompute the statistical tables in a separate directory, use the following command on one line:
```
node eval/stats_and_audit.mjs --layer1 results/layer1_results.json --layer2 results/layer2_results.json --out-dir reproduced
```
Run `npm run charts` on a working copy with the frozen results and a supported rasterizer. The default Layer 1 command omits LLM-preprocessed systems and can replace the full results. A full rerun requires the vector model and preprocessing artifacts. The recorded answers suffice for offline re-scoring. Fresh generation requires model access and may incur charges. Before sharing, remove absolute local paths from statistical exports and review cached prompts and metadata for identifying information.

## References

[BibTeX](references.bib)

<a id="wu2025longmemeval"></a>

Wu, Di and Wang, Hongwei and Yu, Wenhao and Zhang, Yuwei and Chang, Kai-Wei and Yu, Dong (2025). [LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory](https://arxiv.org/abs/2410.10813). *International Conference on Learning Representations (ICLR)*.

<a id="maharana2024locomo"></a>

Maharana, Adyasha and Lee, Dong-Ho and Tulyakov, Sergey and Bansal, Mohit and Barbieri, Francesco and Fang, Yuwei (2024). [Evaluating Very Long-Term Conversational Memory of LLM Agents](https://arxiv.org/abs/2402.17753). *Proceedings of the 62nd Annual Meeting of the Association for Computational Linguistics (ACL)*.

<a id="packer2023memgpt"></a>

Packer, Charles and Wooders, Sarah and Lin, Kevin and Fang, Vivian and Patil, Shishir G. and Stoica, Ion and Gonzalez, Joseph E. (2023). [MemGPT: Towards LLMs as Operating Systems](https://arxiv.org/abs/2310.08560). *arXiv preprint arXiv:2310.08560*.

<a id="xu2025amem"></a>

Xu, Wujiang and Liang, Zujie and Mei, Kai and Gao, Hang and Tan, Juntao and Zhang, Yongfeng (2025). [A-MEM: Agentic Memory for LLM Agents](https://doi.org/10.52202/085713-0593). *Advances in Neural Information Processing Systems (NeurIPS)*, 38. [arXiv:2502.12110](https://arxiv.org/abs/2502.12110).

<a id="chhikara2025mem0"></a>

Chhikara, Prateek and Khant, Dev and Aryan, Saket and Singh, Taranjeet and Yadav, Deshraj (2025). [Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory](https://arxiv.org/abs/2504.19413). *arXiv preprint arXiv:2504.19413*.

<a id="greshake2023indirect"></a>

Greshake, Kai and Abdelnabi, Sahar and Mishra, Shailesh and Endres, Christoph and Holz, Thorsten and Fritz, Mario (2023). [Not What You've Signed Up For: Compromising Real-World LLM-Integrated Applications with Indirect Prompt Injection](https://arxiv.org/abs/2302.12173). *Proceedings of the 16th ACM Workshop on Artificial Intelligence and Security (AISec)*.

<a id="debenedetti2024agentdojo"></a>

Debenedetti, Edoardo and Zhang, Jie and Balunović, Mislav and Beurer-Kellner, Luca and Fischer, Marc and Tramèr, Florian (2024). [AgentDojo: A Dynamic Environment to Evaluate Prompt Injection Attacks and Defenses for LLM Agents](https://arxiv.org/abs/2406.13352). *Advances in Neural Information Processing Systems (NeurIPS), Datasets and Benchmarks Track*.

<a id="chen2024agentpoison"></a>

Chen, Zhaorun and Xiang, Zhen and Xiao, Chaowei and Song, Dawn and Li, Bo (2024). [AgentPoison: Red-teaming LLM Agents via Poisoning Memory or Knowledge Bases](https://arxiv.org/abs/2407.12784). *Advances in Neural Information Processing Systems (NeurIPS)*.

<a id="xiao2023cpack"></a>

Xiao, Shitao and Liu, Zheng and Zhang, Peitian and Muennighoff, Niklas and Lian, Defu and Nie, Jian-Yun (2023). [C-Pack: Packed Resources For General Chinese Embeddings](https://arxiv.org/abs/2309.07597). *arXiv preprint arXiv:2309.07597*.

<a id="mcnemar1947note"></a>

McNemar, Quinn (1947). Note on the Sampling Error of the Difference Between Correlated Proportions or Percentages. *Psychometrika*, 12(2), 153–157.

<a id="holm1979simple"></a>

Holm, Sture (1979). A Simple Sequentially Rejective Multiple Test Procedure. *Scandinavian Journal of Statistics*, 6(2), 65–70.

<a id="cohen1960coefficient"></a>

Cohen, Jacob (1960). A Coefficient of Agreement for Nominal Scales. *Educational and Psychological Measurement*, 20(1), 37–46.

<a id="byrt1993bias"></a>

Byrt, Ted and Bishop, John and Carlin, John B. (1993). Bias, Prevalence and Kappa. *Journal of Clinical Epidemiology*, 46(5), 423–429.

<a id="zheng2023judging"></a>

Zheng, Lianmin and Chiang, Wei-Lin and Sheng, Ying and Zhuang, Siyuan and Wu, Zhanghao and Zhuang, Yonghao and Lin, Zi and Li, Zhuohan and Li, Dacheng and Xing, Eric P. and Zhang, Hao and Gonzalez, Joseph E. and Stoica, Ion (2023). [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena](https://arxiv.org/abs/2306.05685). *Advances in Neural Information Processing Systems (NeurIPS), Datasets and Benchmarks Track*.
