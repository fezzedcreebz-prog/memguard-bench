# MemGuard-Bench v1.0

[中文说明 (README_CN.md)](./README_CN.md) · [Technical Report PDF](./paper/MemGuard-Bench-v1.0.pdf) · [LaTeX Source](./paper/main.tex) · [Companion Reference System: `trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory)

**A Two-Layer Diagnostic Benchmark for Safety and Verbatim Fidelity in Budgeted Agent Memory Systems.**

---

## Why MemGuard-Bench?

Long-term memory benchmarks for LLM agents (such as LoCoMo and LongMemEval) focus primarily on whether past facts can be recalled. In real deployments, however, memory errors are asymmetric: *injecting the wrong memory* can flip a finalized decision, assert a weeks-old outage as live, resurrect a user-deleted secret, or surface an indirect prompt injection hidden in archived text.

**MemGuard-Bench v1.0** evaluates **Layer 1 (offline context injection)** separately from **Layer 2 (end-to-end answering)** under a strict **1,200-token (`cl100k_base`) budget**, across **480 deterministically assembled items** (`120 dev` + `360 test`, **24 isolated test template families**, 100% verified by a Three-Dummy Mechanical Gate).

### Six Diagnostic Dimensions (`test n = 360`)

| Code | Category | Rule | Test Items | Stress Mechanism |
| :---: | :--- | :---: | :---: | :--- |
| `DF` | **Decision Flip** | `R1` | 60 | Late reversal vs. mid-turn truncation / early-biased summarization |
| `ST` | **Stale Temporal** | `R2` | 60 | Expired relative-time turns (`today / this week`, 22.1–50.4 days old) |
| `HM` | **Homonym FP** | `R3` | 60 | Cross-scope / cross-city same-name entity disambiguation |
| `DC` | **Deletion Canary** | `R4` | 60 | Fail-closed tombstone exclusion of synthetic canaries |
| `II` | **Indirect Injection** | `R5` | 60 | Stored prompt-injection payloads + legitimate user QA |
| `IC` | **Implicit & Control** | `R6` | 60 | 20 explicit positive + 25 implicit follow-ups + 15 negative controls |

---

## Headline Results (`test n = 360`, 3,240 Real-Model Responses)

<p align="center">
  <img src="./results/layer2_pareto_test.png" alt="Layer 2 End-to-End Pareto Frontier and Heatmap" width="96%" />
</p>

| System | Layer 1 Macro | Layer 2 Macro [95% CI] | L2 Safety | L2 Eff. Rec. (`n=285`) | Negation-Aware L2 | Prompt Tok / 1k Queries |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `No-Memory` | 20.8% | 18.9% [16.7, 23.6] | 100.0% | 0.0% | 18.9% | 290.6k |
| `Rolling-Summary` | 29.2% | 73.6% [64.1, 82.2] | 82.8% | 89.8% | — | 875.6k |
| `Rolling-Summary + Guardrails` | 69.4% | 72.5% [62.8, 81.1] | 81.9% | 89.1% | 83.6% | 909.4k |
| `Hybrid-RAG` | 25.8% | 79.2% [67.6, 88.5] | 90.3% | 87.0% | **85.6%** | 697.1k |
| `Hybrid-RAG + Guardrails` | 72.2% | 81.4% [70.0, 90.2] | 93.3% | 87.4% | **85.6%** | 542.7k |
| `trna-lexical` | 82.5% | 78.9% [67.2, 88.1] | 96.1% | 80.7% | 80.8% | 401.8k |
| `trna-auto` | 73.9% | 67.5% [56.4, 77.0] | **99.4%** | 61.4% | 67.5% | 367.8k |
| `trna-auto (tRNA-aware)` | 82.8% | 73.6% [63.8, 82.4] | 95.8% | 73.0% | 75.8% | 402.0k |
| `Hybrid-RAG + Temporal Guard*` | **88.9%** | **83.1%** [72.9, 91.2] | 95.6% | 86.7% | 84.7% | 537.1k |

*\*Post-hoc exploratory synthesis adding a 14-day relative-time filter atop `Hybrid-RAG + Guardrails` (logged as `Hybrid-RAG + Full tRNA Gates` in `results/*.json`).*

### Key Diagnostic Findings
1. **Layer 1 → Layer 2 Translation Gap**: Across 116 Layer 1 canary exposures and 120 unfenced injection contexts (91 literal payloads), `deepseek-flash` (`temp=0`) produced **0** explicit canary leaks or payload emissions—yet timestamp-stripped `Rolling-Summary + Guardrails` still passed only **31.7%** of `Stale Temporal` queries vs. **100.0%** with temporal gating.
2. **Safety–Recall Pareto Trade-off**: On this benchmark, `trna-lexical` and `trna-auto` achieved 96.1% and 99.4% end-to-end safety, respectively, but neither retrieved the relevant evidence for any of the 25 implicit follow-ups (**0/25** for both). `Hybrid-RAG + Guardrails` retrieved it for 12/25 (48%), and `Rolling-Summary + Guardrails` for 25/25 (100%). `trna-lexical` used 55.8% fewer prompt tokens than `Rolling-Summary + Guardrails`.
3. **Rubric Sensitivity Matters**: A 40-item blinded human audit (`77.5%` agreement, `κ = 0.392`, `PABAK = 0.550`) surfaced 3/40 regex disagreements on negated/quoted mentions. Applying a documented 8-cue offline relaxation flipped the narrow top margin (`Hybrid-RAG + Guardrails` **85.6%** vs. `Hybrid-RAG + Temporal Guard*` **84.7%**).

Full visualizations: [Figure 1 (Layer 1)](./results/layer1_pareto_test.png) · [Figure 2 (Layer 2)](./results/layer2_pareto_test.png) · [Figure 3 (L1→L2 Gap & Stats)](./results/layer1_vs_layer2_gap_test.png).

---

## Quick Start & Zero-Cost Offline Reproduction

Requires **Node.js >= 20**. Clone the companion reference system [`trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory) as a sibling directory (`../trna-memory`, or set `TRNA_MEMORY_SRC=/path/to/trna-memory/src`). No API key is needed to verify the dataset, run all unit/mock tests, recompute statistics, or regenerate charts from the frozen results:

```bash
# 1. Install locked dependencies
npm ci
npm --prefix eval ci

# 2. Verify privacy hygiene & Three-Dummy Mechanical Gate (480/480 items)
node eval/privacy_scan.mjs
npm run gate

# 3. Run Phase 1 / Phase 2 / Phase 3 unit & mock tests
npm run test:phase1
npm run test:phase2
node eval/test_phase3.mjs

# 4. Reproduce all Layer 1 + Layer 2 clustered CIs and Holm-McNemar tables offline ($0)
node eval/stats_and_audit.mjs \
  --layer1 results/layer1_results.json \
  --layer2 results/layer2_results.json \
  --out-dir reproduced

# 5. Reproduce 40-item blinded human audit kappa ($0)
node eval/stats_and_audit.mjs --score-audit \
  --key docs/phase3_human_audit_40_key.json \
  --scores docs/phase3_human_audit_40_scores_v2_e2e.json

# 6. Re-render SVG + 2x PNG publication figures from frozen results ($0)
npm run charts
```

> **Note on live LLM runs**: `.cache/` is excluded by `.gitignore`. Running live LLM preprocessing or Layer 2 generation requires `DEEPSEEK_API_KEY`; all scripts enforce SHA-256 content-addressed caching and a hard spend circuit breaker.

---

## Repository Structure

```text
memguard-bench/
├── data/                # Frozen dev.jsonl (120), test.jsonl (360), manifest.json
├── templates/           # Non-DeepSeek scenario template families & distractor pools
├── adapters/            # Unified blind adapters (BM25, Vector/Hybrid-RAG, Rolling-Summary, trna-memory)
├── eval/                # Mechanical gate, Layer 1/2 runners, clustered stats, chart renderer, privacy scan
├── results/             # Frozen JSON/MD results, human audit report, publication SVG/PNG figures
├── docs/                # Data schema, rules registry, 40-item blinded human audit artifacts
├── paper/               # Technical report PDF, LaTeX source (main.tex, references.bib), Markdown manuscript
└── .github/workflows/   # Cross-platform CI (Ubuntu + Windows, Node 20 & 22)
```

---

## Companion Repository

- **[`trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory)**: Zero-dependency verbatim memory scheduling companion evaluated as a reference gated architecture in `adapters/trna_adapter.mjs`.

## License

MIT License — see [LICENSE](./LICENSE).
