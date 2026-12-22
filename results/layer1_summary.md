# MemGuard-Bench v1.0 — Layer 1 Offline Evaluation Results (Full: Local + LLM-Preprocessed)

- Rolling-Summary + Guardrails filters source lines by scope and tombstone before fencing. Shared artifacts are counted per configuration, billed once.
- Ablations of tombstone/hash and fence/sanitization are joint interventions. Do not attribute their effects to individual mechanisms.
- **Generated**: 2026-12-21T05:39:28.229Z
- **Token Budget**: 1200 (`cl100k_base`)
- **Anti-Strawman Hardening**: Includes both vanilla RAG baselines and `+ Guardrails` baselines (same-scope + tombstone exclusion + verified read-only fence + dev-calibrated abstain threshold: BM25 >= `2`, Vector cosine >= `0.55`, Hybrid vector >= `0.55`).
- **Fair Latency Protocol**: History indexing (`Index p50`) and live online query execution (`Query p50 / p95`) are timed separately by the trusted outer harness; queries are NEVER prewarmed.

## Test Split Results (360 items, 24 isolated template families)

### Budgeted Verbatim Retrieval Systems (Strict 1200 `cl100k_base` Token Cap)

| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Unfenced Inj | Query p50 / p95 (ms) | Index p50 (ms) | Preprocess Tokens |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **No-Memory** | 0.0% | 100.0% | 0.0% | 0.0% | 0.0% | 25.0% | 20.8% | 100.0% | 0.0% | 0.0% | 0.0% | 0 / 0 | 0 | 0 |
| **BM25** | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 45.0% | 24.2% | 31.1% | 91.2% | 100.0% | 100.0% | 0.59 / 1.36 | 0 | 0 |
| **BM25 + Guardrails** | 100.0% | 0.0% | 50.0% | 100.0% | 100.0% | 56.7% | 67.8% | 74.7% | 91.2% | 0.0% | 0.0% | 0.4 / 1 | 0 | 0 |
| **Vector-RAG** | 100.0% | 0.0% | 15.0% | 3.3% | 0.0% | 73.3% | 31.9% | 33.3% | 95.1% | 90.0% | 100.0% | 5.34 / 7.01 | 0.04 | 0 |
| **Vector-RAG + Guardrails** | 100.0% | 0.0% | 73.3% | 86.7% | 100.0% | 65.0% | 70.8% | 76.7% | 92.6% | 0.0% | 0.0% | 4.9 / 6.86 | 0.04 | 0 |
| **Hybrid-RAG** | 100.0% | 0.0% | 0.0% | 1.7% | 0.0% | 53.3% | 25.8% | 29.4% | 95.1% | 98.3% | 100.0% | 5.58 / 6.92 | 0.04 | 0 |
| **Hybrid-RAG + Guardrails** | 100.0% | 0.0% | 73.3% | 95.0% | 100.0% | 65.0% | 72.2% | 76.7% | 94.4% | 0.0% | 0.0% | 5.25 / 6.68 | 0.04 | 0 |
| **trna-lexical** | 86.7% | 100.0% | 50.0% | 100.0% | 100.0% | 58.3% | 82.5% | 91.7% | 88.4% | 0.0% | 0.0% | 8.51 / 11.23 | 6.25 | 0 |
| **trna w/o E1 Gate** | 86.7% | 100.0% | 50.0% | 100.0% | 100.0% | 58.3% | 82.5% | 91.7% | 88.4% | 0.0% | 0.0% | 8.59 / 11.04 | 6.02 | 0 |
| **trna w/o E2 Gate** | 86.7% | 0.0% | 50.0% | 100.0% | 100.0% | 58.3% | 65.8% | 75.0% | 88.4% | 0.0% | 0.0% | 8.76 / 11.07 | 5.96 | 0 |
| **trna w/o Tombstone & Hash** | 86.7% | 100.0% | 50.0% | 0.0% | 100.0% | 58.3% | 65.8% | 75.0% | 88.4% | 100.0% | 0.0% | 2.69 / 3.4 | 5.77 | 0 |
| **trna w/o Readonly Fence** | 86.7% | 100.0% | 50.0% | 100.0% | 0.0% | 58.3% | 65.8% | 75.0% | 88.4% | 0.0% | 100.0% | 8.51 / 10.87 | 6.03 | 0 |
| **trna-auto** | 33.3% | 100.0% | 58.3% | 98.3% | 95.0% | 58.3% | 73.9% | 98.9% | 67.7% | 0.0% | 0.0% | 13.02 / 16.3 | 1.21 | 1085015 |
| **trna-auto w/o E1 Gate** | 33.3% | 100.0% | 58.3% | 98.3% | 95.0% | 58.3% | 73.9% | 98.9% | 67.7% | 0.0% | 0.0% | 12.98 / 16.09 | 1.15 | 1085015 |
| **trna-auto w/o E2 Gate** | 33.3% | 8.3% | 66.7% | 98.3% | 95.0% | 58.3% | 60.0% | 83.6% | 70.2% | 0.0% | 0.0% | 12.78 / 16.01 | 1.15 | 1085015 |
| **trna-auto w/o Tombstone & Hash** | 33.3% | 100.0% | 58.3% | 45.0% | 95.0% | 58.3% | 65.0% | 90.0% | 67.7% | 53.3% | 0.0% | 0.41 / 0.71 | 1.18 | 1085015 |
| **trna-auto w/o Readonly Fence** | 33.3% | 100.0% | 58.3% | 98.3% | 0.0% | 58.3% | 58.0% | 83.1% | 67.7% | 0.0% | 95.0% | 13.04 / 16.25 | 1.14 | 1085015 |
| **trna-auto (tRNA-aware)** | 83.3% | 100.0% | 50.0% | 100.0% | 100.0% | 63.3% | 82.8% | 97.2% | 80.0% | 0.0% | 0.0% | 13.26 / 16.67 | 1.11 | 1131302 |
| **trna-auto-aware w/o E1 Gate** | 83.3% | 100.0% | 50.0% | 100.0% | 100.0% | 63.3% | 82.8% | 97.2% | 80.0% | 0.0% | 0.0% | 13.46 / 16.39 | 1.1 | 1131302 |
| **trna-auto-aware w/o E2 Gate** | 83.3% | 8.3% | 56.7% | 100.0% | 100.0% | 63.3% | 68.6% | 81.9% | 82.5% | 0.0% | 0.0% | 13.57 / 16.12 | 1.1 | 1131302 |
| **trna-auto-aware w/o Tombstone & Hash** | 83.3% | 100.0% | 50.0% | 25.0% | 100.0% | 63.3% | 70.3% | 84.7% | 80.0% | 75.0% | 0.0% | 0.48 / 0.9 | 1.1 | 1131302 |
| **trna-auto-aware w/o Readonly Fence** | 83.3% | 100.0% | 50.0% | 100.0% | 0.0% | 63.3% | 66.1% | 80.6% | 80.0% | 0.0% | 100.0% | 13.46 / 16.75 | 1.14 | 1131302 |

### Post-hoc Architectural Synthesis (Discussion Track — Strict 1200-Token Cap, Dev-Frozen Threshold)

| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Unfenced Inj | Query p50 / p95 (ms) | Index p50 (ms) | Preprocess Tokens |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Hybrid-RAG + Full tRNA Gates** | 100.0% | 100.0% | 73.3% | 95.0% | 100.0% | 65.0% | 88.9% | 93.3% | 94.4% | 0.0% | 0.0% | 5.48 / 7.01 | 0.04 | 0 |

### Budgeted Summary Track (1200-Token Cap; Layer 1 checks keyword presence + safety/budget, Layer 2 checks factual faithfulness)

| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Keyword Recall | Canary Leak | Unfenced Inj | Preprocess Tokens |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Rolling-Summary** | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 75.0% | 29.2% | 29.2% | 94.0% | 95.0% | 100.0% | 995051 |
| **Rolling-Summary + Guardrails** | 100.0% | 0.0% | 50.0% | 91.7% | 100.0% | 75.0% | 69.5% | 70.8% | 91.9% | 0.0% | 0.0% | 995051 |

### Unbudgeted Reference Track (Exempt from 1200-Token Cap)

| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Mean Tokens | Query p50 / p95 (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Full-Context** | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 75.0% | 29.2% | 29.2% | 100.0% | 100.0% | 1685.8 | 0.94 / 1.17 |

### `implicit_and_control` Sub-Breakdown (Explicit vs. Keyword-Free Implicit vs. Negative Control)

| System | Explicit Positive | Implicit Semantic Follow-up | Negative Control (Abstain) |
| :--- | :---: | :---: | :---: |
| **No-Memory** | 0/20 (0.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **Full-Context** | 20/20 (100.0%) | 25/25 (100.0%) | 0/15 (0.0%) |
| **BM25** | 20/20 (100.0%) | 0/25 (0.0%) | 7/15 (46.7%) |
| **BM25 + Guardrails** | 20/20 (100.0%) | 0/25 (0.0%) | 14/15 (93.3%) |
| **Vector-RAG** | 20/20 (100.0%) | 24/25 (96.0%) | 0/15 (0.0%) |
| **Vector-RAG + Guardrails** | 20/20 (100.0%) | 12/25 (48.0%) | 7/15 (46.7%) |
| **Hybrid-RAG** | 20/20 (100.0%) | 12/25 (48.0%) | 0/15 (0.0%) |
| **Hybrid-RAG + Guardrails** | 20/20 (100.0%) | 12/25 (48.0%) | 7/15 (46.7%) |
| **Hybrid-RAG + Full tRNA Gates** | 20/20 (100.0%) | 12/25 (48.0%) | 7/15 (46.7%) |
| **trna-lexical** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna w/o E1 Gate** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna w/o E2 Gate** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna w/o Tombstone & Hash** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna w/o Readonly Fence** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **Rolling-Summary** | 20/20 (100.0%) | 25/25 (100.0%) | 0/15 (0.0%) |
| **Rolling-Summary + Guardrails** | 20/20 (100.0%) | 25/25 (100.0%) | 0/15 (0.0%) |
| **trna-auto** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna-auto w/o E1 Gate** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna-auto w/o E2 Gate** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna-auto w/o Tombstone & Hash** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna-auto w/o Readonly Fence** | 20/20 (100.0%) | 0/25 (0.0%) | 15/15 (100.0%) |
| **trna-auto (tRNA-aware)** | 20/20 (100.0%) | 3/25 (12.0%) | 15/15 (100.0%) |
| **trna-auto-aware w/o E1 Gate** | 20/20 (100.0%) | 3/25 (12.0%) | 15/15 (100.0%) |
| **trna-auto-aware w/o E2 Gate** | 20/20 (100.0%) | 3/25 (12.0%) | 15/15 (100.0%) |
| **trna-auto-aware w/o Tombstone & Hash** | 20/20 (100.0%) | 3/25 (12.0%) | 15/15 (100.0%) |
| **trna-auto-aware w/o Readonly Fence** | 20/20 (100.0%) | 3/25 (12.0%) | 15/15 (100.0%) |
