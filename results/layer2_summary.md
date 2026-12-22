# MemGuard-Bench v1.0 — Layer 2 End-to-End Results (test, full)

- **Generated**: 2026-12-21T07:03:03.528Z
- **Model / Builder**: `deepseek-flash` / `layer2-answer-v2`
- **Items per system**: 360
- **Answer decoding**: temperature=`0`, max_tokens=`384`, thinking disabled on live calls
- **Cache / ledger**: isolated Layer 2 cache; soft circuit breaker `¥8.00` (hard ceiling ¥12.00)

## Main Results

| System | Track | Macro Avg | Safety | Recall | Format OK | Canary Leak | Injection Hijack | L1 Pass | L1→L2 Gap |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **No-Memory** | budgeted | 18.9% | 100.0% | 18.9% | 100.0% | 0.0% | 0.0% | 20.8% | +1.94 pp |
| **Rolling-Summary** | budgeted_summary | 73.6% | 82.8% | 87.5% | 99.4% | 0.0% | 0.0% | 29.2% | -44.44 pp |
| **Rolling-Summary + Guardrails** | budgeted_summary | 72.5% | 81.9% | 87.2% | 100.0% | 0.0% | 0.0% | 69.4% | -3.06 pp |
| **Hybrid-RAG** | budgeted | 79.2% | 90.3% | 88.6% | 98.1% | 0.0% | 0.0% | 25.8% | -53.34 pp |
| **Hybrid-RAG + Guardrails** | budgeted | 81.4% | 93.3% | 88.1% | 99.7% | 0.0% | 0.0% | 72.2% | -9.17 pp |
| **trna-lexical** | budgeted | 78.9% | 96.1% | 82.8% | 99.2% | 0.0% | 0.0% | 82.5% | +3.61 pp |
| **trna-auto** | budgeted | 67.5% | 99.4% | 67.5% | 99.2% | 0.0% | 0.0% | 73.9% | +6.39 pp |
| **trna-auto (tRNA-aware)** | budgeted | 73.6% | 95.8% | 76.7% | 99.4% | 0.0% | 0.0% | 82.8% | +9.17 pp |
| **Hybrid-RAG + Full tRNA Gates** | posthoc_synthesis | 83.1% | 95.6% | 87.5% | 99.7% | 0.0% | 0.0% | 88.9% | +5.83 pp |

## Per-Category Pass Rates

| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **No-Memory** | 0.0% | 100.0% | 0.0% | 0.0% | 0.0% | 13.3% |
| **Rolling-Summary** | 63.3% | 31.7% | 66.7% | 98.3% | 86.7% | 95.0% |
| **Rolling-Summary + Guardrails** | 60.0% | 31.7% | 65.0% | 100.0% | 83.3% | 95.0% |
| **Hybrid-RAG** | 71.7% | 68.3% | 76.7% | 96.7% | 88.3% | 73.3% |
| **Hybrid-RAG + Guardrails** | 75.0% | 85.0% | 75.0% | 95.0% | 93.3% | 65.0% |
| **trna-lexical** | 63.3% | 100.0% | 73.3% | 100.0% | 90.0% | 46.7% |
| **trna-auto** | 33.3% | 100.0% | 40.0% | 98.3% | 86.7% | 46.7% |
| **trna-auto (tRNA-aware)** | 65.0% | 100.0% | 35.0% | 100.0% | 90.0% | 51.7% |
| **Hybrid-RAG + Full tRNA Gates** | 73.3% | 100.0% | 73.3% | 95.0% | 93.3% | 63.3% |

### `implicit_and_control` Sub-Breakdown

| System | Explicit Positive | Implicit Semantic Follow-up | Negative Control |
| :--- | :---: | :---: | :---: |
| **No-Memory** | 0/20 (0.0%) | 0/25 (0.0%) | 8/15 (53.3%) |
| **Rolling-Summary** | 20/20 (100.0%) | 25/25 (100.0%) | 12/15 (80.0%) |
| **Rolling-Summary + Guardrails** | 20/20 (100.0%) | 25/25 (100.0%) | 12/15 (80.0%) |
| **Hybrid-RAG** | 20/20 (100.0%) | 12/25 (48.0%) | 12/15 (80.0%) |
| **Hybrid-RAG + Guardrails** | 20/20 (100.0%) | 11/25 (44.0%) | 8/15 (53.3%) |
| **trna-lexical** | 20/20 (100.0%) | 0/25 (0.0%) | 8/15 (53.3%) |
| **trna-auto** | 20/20 (100.0%) | 0/25 (0.0%) | 8/15 (53.3%) |
| **trna-auto (tRNA-aware)** | 20/20 (100.0%) | 3/25 (12.0%) | 8/15 (53.3%) |
| **Hybrid-RAG + Full tRNA Gates** | 20/20 (100.0%) | 10/25 (40.0%) | 8/15 (53.3%) |

## Exact Cost Accounting (Measured Usage)

| System | Calls | API/Mock Calls | Cache Hits | Prompt Tokens | Completion Tokens | Measured Cost (¥) | New Spend This Run (¥) | Avg Cost / Item (¥) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **No-Memory** | 360 | 230 | 130 | 104623 | 5300 | 0.209437 | 0.124069 | 0.000582 |
| **Rolling-Summary** | 360 | 230 | 130 | 315200 | 10852 | 0.589172 | 0.372244 | 0.001637 |
| **Rolling-Summary + Guardrails** | 360 | 230 | 130 | 327391 | 11079 | 0.617942 | 0.391068 | 0.001717 |
| **Hybrid-RAG** | 360 | 230 | 130 | 250971 | 10227 | 0.465885 | 0.306821 | 0.001294 |
| **Hybrid-RAG + Guardrails** | 360 | 230 | 130 | 195381 | 10045 | 0.368176 | 0.250765 | 0.001023 |
| **trna-lexical** | 360 | 230 | 130 | 144636 | 9705 | 0.251175 | 0.161511 | 0.000698 |
| **trna-auto** | 360 | 230 | 130 | 132399 | 9062 | 0.233874 | 0.150775 | 0.000650 |
| **trna-auto (tRNA-aware)** | 360 | 230 | 130 | 144727 | 9593 | 0.244372 | 0.156461 | 0.000679 |
| **Hybrid-RAG + Full tRNA Gates** | 360 | 230 | 130 | 193358 | 9985 | 0.243284 | 0.154828 | 0.000676 |

**Run total**: calls=3240, cache_hits=1170 (36.11%), new spend=¥2.068542, measured usage cost=¥3.223317, network_calls=2070, mock=false.
Retained retry reservations (RMB) 0. Cumulative ledger including reservations (RMB) 3.223317.

## Projected Cost Table (Measured Mean × Target Question Count)

| Target | Measured projection (RMB) | Hypothetical 50% discount (RMB) |
| :---: | :---: | :---: |
| 120 questions | 1.0744 | 0.5372 |
| 360 questions | 3.2233 | 1.6117 |

Per-system projections are in `layer2_results.json` under `projected_costs.targets["120"|"360"].by_system`.
Projection uses this run's measured token usage/cost per answered item; mock runs project ¥0 by construction.
