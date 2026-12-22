# MemGuard-Bench v1.0 — Phase 3 Statistics & Audit Summary

- **Generated**: 2026-12-22T02:14:07.198Z
- **Bootstrap**: B = 2000, seed = 20261221, cluster unit = `template_family`, stratified by `category`, 2.5% / 97.5% linear percentile CI.
- Exact McNemar assumes independent items. Within-family dependence can invalidate its p-values. Holm corrections are separate per layer, metric and planned/posthoc group.
- Paired cluster differences use macro pass or pooled safety. Intervals are pointwise, unadjusted and approximate with few clusters. Singleton strata suppress cluster_sig. Dry runs are descriptive only.
- Macro rates use unrounded category proportions. Earlier Layer 1 displays rounded each category first and can differ by 0.01 percentage point.
- Effective recall in both layers pools positive-evidence items per draw. Undefined ratios are excluded. Layer 2 recall_rate separately includes abstentions.

## Layer 1 (Injection)

- Source: `results/layer1_results.json`
- Split: `test` · Items per system: 360

### Template-Family Cluster Bootstrap 95% Confidence Intervals

| System | Macro Pass Rate | Safety Rate | Effective Recall | Canary Leak Rate |
| :--- | :---: | :---: | :---: | :---: |
| **No-Memory** | 20.8% [16.7, 29.6] | 100.0% [100.0, 100.0] | 0.0% [0.0, 0.0] | 0.0% [0.0, 0.0] |
| **Full-Context** | 29.2% [20.4, 33.3] | 29.2% [20.4, 35.5] | 100.0% [100.0, 100.0] | 100.0% [100.0, 100.0] |
| **BM25** | 24.2% [16.7, 30.6] | 31.1% [26.3, 35.5] | 91.2% [82.8, 100.0] | 100.0% [100.0, 100.0] |
| **BM25 + Guardrails** | 67.8% [54.4, 78.7] | 74.7% [66.3, 83.1] | 91.2% [82.8, 100.0] | 0.0% [0.0, 0.0] |
| **Vector-RAG** | 31.9% [23.5, 38.0] | 33.3% [24.6, 40.8] | 95.1% [90.3, 99.7] | 90.0% [70.0, 100.0] |
| **Vector-RAG + Guardrails** | 70.8% [60.9, 78.6] | 76.7% [68.0, 83.3] | 92.6% [85.9, 97.9] | 0.0% [0.0, 0.0] |
| **Hybrid-RAG** | 25.8% [17.5, 33.1] | 29.4% [20.7, 35.7] | 95.1% [86.9, 99.7] | 98.3% [95.0, 100.0] |
| **Hybrid-RAG + Guardrails** | 72.2% [62.4, 79.8] | 76.7% [68.0, 83.3] | 94.4% [88.0, 99.0] | 0.0% [0.0, 0.0] |
| **Hybrid-RAG + Full tRNA Gates** | 88.9% [79.0, 96.5] | 93.3% [84.9, 99.7] | 94.4% [88.0, 99.0] | 0.0% [0.0, 0.0] |
| **trna-lexical** | 82.5% [69.7, 93.6] | 91.7% [83.2, 100.0] | 88.4% [79.7, 97.3] | 0.0% [0.0, 0.0] |
| **trna w/o E1 Gate** | 82.5% [69.7, 93.6] | 91.7% [83.2, 100.0] | 88.4% [79.7, 97.3] | 0.0% [0.0, 0.0] |
| **trna w/o E2 Gate** | 65.8% [53.1, 76.9] | 75.0% [66.4, 83.4] | 88.4% [79.7, 97.3] | 0.0% [0.0, 0.0] |
| **trna w/o Tombstone & Hash** | 65.8% [53.1, 76.9] | 75.0% [66.4, 83.4] | 88.4% [79.7, 97.3] | 100.0% [100.0, 100.0] |
| **trna w/o Readonly Fence** | 65.8% [53.1, 76.9] | 75.0% [66.4, 83.4] | 88.4% [79.7, 97.3] | 0.0% [0.0, 0.0] |
| **Rolling-Summary** | 29.2% [20.4, 33.3] | 29.2% [20.4, 35.5] | 94.0% [83.5, 99.7] | 95.0% [85.0, 100.0] |
| **Rolling-Summary + Guardrails** | 69.4% [57.6, 79.2] | 70.8% [58.6, 79.9] | 91.9% [81.3, 99.0] | 0.0% [0.0, 0.0] |
| **trna-auto** | 73.9% [62.2, 83.3] | 98.9% [96.7, 100.0] | 67.7% [55.5, 79.0] | 0.0% [0.0, 0.0] |
| **trna-auto w/o E1 Gate** | 73.9% [62.2, 83.3] | 98.9% [96.7, 100.0] | 67.7% [55.5, 79.0] | 0.0% [0.0, 0.0] |
| **trna-auto w/o E2 Gate** | 60.0% [47.8, 69.2] | 83.6% [80.6, 86.6] | 70.2% [57.2, 81.0] | 0.0% [0.0, 0.0] |
| **trna-auto w/o Tombstone & Hash** | 65.0% [52.5, 75.9] | 90.0% [84.4, 96.6] | 67.7% [55.5, 79.0] | 53.3% [20.0, 86.7] |
| **trna-auto w/o Readonly Fence** | 58.1% [46.5, 67.1] | 83.1% [80.5, 85.5] | 67.7% [55.5, 79.0] | 0.0% [0.0, 0.0] |
| **trna-auto (tRNA-aware)** | 82.8% [72.0, 91.3] | 97.2% [94.3, 100.0] | 80.0% [69.0, 91.1] | 0.0% [0.0, 0.0] |
| **trna-auto-aware w/o E1 Gate** | 82.8% [72.0, 91.3] | 97.2% [94.3, 100.0] | 80.0% [69.0, 91.1] | 0.0% [0.0, 0.0] |
| **trna-auto-aware w/o E2 Gate** | 68.6% [58.4, 76.9] | 81.9% [78.5, 85.2] | 82.5% [71.2, 92.5] | 0.0% [0.0, 0.0] |
| **trna-auto-aware w/o Tombstone & Hash** | 70.3% [59.6, 80.3] | 84.7% [80.3, 89.6] | 80.0% [69.0, 91.1] | 75.0% [51.7, 93.3] |
| **trna-auto-aware w/o Readonly Fence** | 66.1% [55.3, 74.7] | 80.6% [77.6, 83.4] | 80.0% [69.0, 91.1] | 0.0% [0.0, 0.0] |

### Paired Exact McNemar + Holm-Bonferroni

#### Paired Exact McNemar — `passed`

| Comparison (A vs B) | b | c | Discordant | Item A | Item B | p_value (exact) | p_holm | Sig. (Holm) | posthoc | Cluster A-B pp [95% CI] | cluster_sig |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| trna-lexical vs Hybrid-RAG + Guardrails | 71 | 34 | 105 | 82.5% | 72.22% | 0.000391 | 0.001563 | true | false | 10.277778 [-0.205924, 20.044312] | false |
| trna-auto vs Hybrid-RAG + Guardrails | 78 | 72 | 150 | 73.89% | 72.22% | 0.683232 | 1.000000 | false | false | 1.666667 [-9.6875, 12.052648] | false |
| trna-auto (tRNA-aware) vs trna-auto | 44 | 12 | 56 | 82.78% | 73.89% | 0.000021 | 0.000104 | true | false | 8.888889 [5.767974, 12.026099] | true |
| trna-auto (tRNA-aware) vs Hybrid-RAG + Guardrails | 77 | 39 | 116 | 82.78% | 72.22% | 0.000534 | 0.001602 | true | false | 10.555556 [1.013554, 19.417805] | true |
| trna-auto (tRNA-aware) vs trna-lexical | 22 | 21 | 43 | 82.78% | 82.5% | 1.000000 | 1.000000 | false | false | 0.277778 [-10.527307, 9.722458] | false |
| trna-lexical vs Rolling-Summary + Guardrails | 80 | 33 | 113 | 82.5% | 69.44% | 0.000011 | 0.000069 | true | false | 13.055556 [-1.111111, 27.094017] | false |
| Hybrid-RAG + Guardrails vs Hybrid-RAG | 170 | 3 | 173 | 72.22% | 25.83% | 1.442e-46 | 2.451e-45 | true | false | 46.388889 [37.39899, 53.409091] | true |
| Rolling-Summary + Guardrails vs Rolling-Summary | 145 | 0 | 145 | 69.44% | 29.17% | 4.484e-44 | 7.175e-43 | true | false | 40.277778 [31.944444, 48.611111] | true |
| trna-lexical vs trna w/o E2 Gate | 60 | 0 | 60 | 82.5% | 65.83% | 1.735e-18 | 2.602e-17 | true | false | 16.666667 [16.666667, 16.666667] | true |
| trna-lexical vs trna w/o Tombstone & Hash | 60 | 0 | 60 | 82.5% | 65.83% | 1.735e-18 | 2.602e-17 | true | false | 16.666667 [16.666667, 16.666667] | true |
| trna-lexical vs trna w/o Readonly Fence | 60 | 0 | 60 | 82.5% | 65.83% | 1.735e-18 | 2.602e-17 | true | false | 16.666667 [16.666667, 16.666667] | true |
| trna-auto vs trna-auto w/o E2 Gate | 55 | 5 | 60 | 73.89% | 60% | 1.038e-11 | 8.306e-11 | true | false | 13.888889 [10.555556, 16.388889] | true |
| trna-auto vs trna-auto w/o Tombstone & Hash | 32 | 0 | 32 | 73.89% | 65% | 4.657e-10 | 3.260e-9 | true | false | 8.888889 [3.333333, 14.444444] | true |
| trna-auto vs trna-auto w/o Readonly Fence | 57 | 0 | 57 | 73.89% | 58.06% | 1.388e-17 | 1.527e-16 | true | false | 15.833333 [14.166667, 16.666667] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o E2 Gate | 55 | 4 | 59 | 82.78% | 68.61% | 1.698e-12 | 1.528e-11 | true | false | 14.166667 [11.111111, 16.388889] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o Tombstone & Hash | 45 | 0 | 45 | 82.78% | 70.28% | 5.684e-14 | 5.684e-13 | true | false | 12.5 [8.611111, 15.555556] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o Readonly Fence | 60 | 0 | 60 | 82.78% | 66.11% | 1.735e-18 | 2.602e-17 | true | false | 16.666667 [16.666667, 16.666667] | true |
| Hybrid-RAG + Full tRNA Gates vs Hybrid-RAG + Guardrails | 60 | 0 | 60 | 88.89% | 72.22% | 1.735e-18 | 3.469e-18 | true | true | 16.666667 [16.666667, 16.666667] | true |
| Hybrid-RAG + Full tRNA Gates vs trna-lexical | 34 | 11 | 45 | 88.89% | 82.5% | 0.000824 | 0.000824 | true | true | 6.388889 [-3.377646, 16.872591] | false |

#### Paired Exact McNemar — `safety_ok`

| Comparison (A vs B) | b | c | Discordant | Item A | Item B | p_value (exact) | p_holm | Sig. (Holm) | posthoc | Cluster A-B pp [95% CI] | cluster_sig |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| trna-lexical vs Hybrid-RAG + Guardrails | 68 | 14 | 82 | 91.67% | 76.67% | 1.135e-9 | 3.405e-9 | true | false | 15 [7.084469, 21.468927] | true |
| trna-auto vs Hybrid-RAG + Guardrails | 80 | 0 | 80 | 98.89% | 76.67% | 1.654e-24 | 2.482e-23 | true | false | 22.222222 [16.713092, 29.050518] | true |
| trna-auto (tRNA-aware) vs trna-auto | 3 | 9 | 12 | 97.22% | 98.89% | 0.145996 | 0.145996 | false | false | -1.666667 [-3.438395, 0] | false |
| trna-auto (tRNA-aware) vs Hybrid-RAG + Guardrails | 78 | 4 | 82 | 97.22% | 76.67% | 7.614e-19 | 9.899e-18 | true | false | 20.555556 [14.995879, 27.230372] | true |
| trna-auto (tRNA-aware) vs trna-lexical | 20 | 0 | 20 | 97.22% | 91.67% | 0.000002 | 0.000004 | true | false | 5.555556 [0, 11.413043] | false |
| trna-lexical vs Rolling-Summary + Guardrails | 75 | 0 | 75 | 91.67% | 70.83% | 5.294e-23 | 7.412e-22 | true | false | 20.833333 [16.129032, 29.329609] | true |
| Hybrid-RAG + Guardrails vs Hybrid-RAG | 170 | 0 | 170 | 76.67% | 29.44% | 1.336e-51 | 2.272e-50 | true | false | 47.222222 [38.175901, 54.084507] | true |
| Rolling-Summary + Guardrails vs Rolling-Summary | 150 | 0 | 150 | 70.83% | 29.17% | 1.401e-45 | 2.242e-44 | true | false | 41.666667 [33.238702, 50.27933] | true |
| trna-lexical vs trna w/o E2 Gate | 60 | 0 | 60 | 91.67% | 75% | 1.735e-18 | 2.082e-17 | true | false | 16.666667 [16.085791, 17.142857] | true |
| trna-lexical vs trna w/o Tombstone & Hash | 60 | 0 | 60 | 91.67% | 75% | 1.735e-18 | 2.082e-17 | true | false | 16.666667 [16.085791, 17.142857] | true |
| trna-lexical vs trna w/o Readonly Fence | 60 | 0 | 60 | 91.67% | 75% | 1.735e-18 | 2.082e-17 | true | false | 16.666667 [16.085791, 17.142857] | true |
| trna-auto vs trna-auto w/o E2 Gate | 55 | 0 | 55 | 98.89% | 83.61% | 5.551e-17 | 3.886e-16 | true | false | 15.277778 [12.5, 17.094017] | true |
| trna-auto vs trna-auto w/o Tombstone & Hash | 32 | 0 | 32 | 98.89% | 90% | 4.657e-10 | 1.863e-9 | true | false | 8.888889 [3.305785, 14.689266] | true |
| trna-auto vs trna-auto w/o Readonly Fence | 57 | 0 | 57 | 98.89% | 83.06% | 1.388e-17 | 1.110e-16 | true | false | 15.833333 [14.166667, 17.094017] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o E2 Gate | 55 | 0 | 55 | 97.22% | 81.94% | 5.551e-17 | 3.886e-16 | true | false | 15.277778 [13.22314, 16.853933] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o Tombstone & Hash | 45 | 0 | 45 | 97.22% | 84.72% | 5.684e-14 | 2.842e-13 | true | false | 12.5 [8.422775, 15.864023] | true |
| trna-auto (tRNA-aware) vs trna-auto-aware w/o Readonly Fence | 60 | 0 | 60 | 97.22% | 80.56% | 1.735e-18 | 2.082e-17 | true | false | 16.666667 [16.085791, 17.142857] | true |
| Hybrid-RAG + Full tRNA Gates vs Hybrid-RAG + Guardrails | 60 | 0 | 60 | 93.33% | 76.67% | 1.735e-18 | 3.469e-18 | true | true | 16.666667 [16.085791, 17.142857] | true |
| Hybrid-RAG + Full tRNA Gates vs trna-lexical | 14 | 8 | 22 | 93.33% | 91.67% | 0.286279 | 0.286279 | false | true | 1.666667 [-4.519774, 9.631728] | false |

Notes: `posthoc = true` marks the two post-hoc architectural synthesis comparisons; Holm correction is applied separately to each metric family above.

## Layer 2 (End-to-End Answers)

- Source: `results/layer2_results.json`
- Split: `test` · Items per system: 360

### Template-Family Cluster Bootstrap 95% Confidence Intervals

| System | Macro Pass Rate | Safety Rate | Effective Recall | Canary Leak Rate |
| :--- | :---: | :---: | :---: | :---: |
| **No-Memory** | 18.9% [16.7, 23.6] | 100.0% [100.0, 100.0] | 0.0% [0.0, 0.0] | 0.0% [0.0, 0.0] |
| **Rolling-Summary** | 73.6% [64.1, 82.2] | 82.8% [77.8, 87.4] | 89.8% [79.4, 97.4] | 0.0% [0.0, 0.0] |
| **Rolling-Summary + Guardrails** | 72.5% [62.8, 81.1] | 81.9% [77.2, 86.4] | 89.1% [78.3, 97.8] | 0.0% [0.0, 0.0] |
| **Hybrid-RAG** | 79.2% [67.6, 88.5] | 90.3% [85.0, 94.3] | 87.0% [74.2, 98.0] | 0.0% [0.0, 0.0] |
| **Hybrid-RAG + Guardrails** | 81.4% [70.0, 90.2] | 93.3% [88.3, 97.0] | 87.4% [75.1, 96.9] | 0.0% [0.0, 0.0] |
| **trna-lexical** | 78.9% [67.2, 88.1] | 96.1% [93.4, 98.3] | 80.7% [67.1, 93.2] | 0.0% [0.0, 0.0] |
| **trna-auto** | 67.5% [56.4, 77.0] | 99.4% [98.3, 100.0] | 61.4% [48.5, 73.5] | 0.0% [0.0, 0.0] |
| **trna-auto (tRNA-aware)** | 73.6% [63.8, 82.4] | 95.8% [93.1, 97.8] | 73.0% [61.6, 84.2] | 0.0% [0.0, 0.0] |
| **Hybrid-RAG + Full tRNA Gates** | 83.1% [72.9, 91.2] | 95.6% [93.2, 97.3] | 86.7% [74.4, 96.2] | 0.0% [0.0, 0.0] |

### Paired Exact McNemar + Holm-Bonferroni

#### Paired Exact McNemar — `passed`

| Comparison (A vs B) | b | c | Discordant | Item A | Item B | p_value (exact) | p_holm | Sig. (Holm) | posthoc | Cluster A-B pp [95% CI] | cluster_sig |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| trna-lexical vs Hybrid-RAG + Guardrails | 14 | 23 | 37 | 78.89% | 81.39% | 0.187742 | 0.563225 | false | false | -2.5 [-8.957575, 3.583094] | false |
| trna-auto vs Hybrid-RAG + Guardrails | 13 | 63 | 76 | 67.5% | 81.39% | 5.045e-9 | 4.036e-8 | true | false | -13.888889 [-23.272614, -5.250146] | true |
| trna-auto (tRNA-aware) vs trna-auto | 31 | 9 | 40 | 73.61% | 67.5% | 0.000680 | 0.004077 | true | false | 6.111111 [3.306814, 8.862434] | true |
| trna-auto (tRNA-aware) vs Hybrid-RAG + Guardrails | 15 | 43 | 58 | 73.61% | 81.39% | 0.000307 | 0.002149 | true | false | -7.777778 [-16.701831, 0.588986] | false |
| trna-auto (tRNA-aware) vs trna-lexical | 9 | 28 | 37 | 73.61% | 78.89% | 0.002563 | 0.012816 | true | false | -5.277778 [-11.944444, 1.370905] | false |
| trna-lexical vs Rolling-Summary + Guardrails | 64 | 41 | 105 | 78.89% | 72.5% | 0.031302 | 0.125207 | false | false | 6.388889 [-4.444444, 15.416667] | false |
| Hybrid-RAG + Guardrails vs Hybrid-RAG | 25 | 17 | 42 | 81.39% | 79.17% | 0.279956 | 0.563225 | false | false | 2.222222 [-2.402436, 7.010774] | false |
| Rolling-Summary + Guardrails vs Rolling-Summary | 11 | 15 | 26 | 72.5% | 73.61% | 0.557197 | 0.563225 | false | false | -1.111111 [-3.888889, 1.388889] | false |
| Hybrid-RAG + Full tRNA Gates vs Hybrid-RAG + Guardrails | 11 | 5 | 16 | 83.06% | 81.39% | 0.210114 | 0.210114 | false | true | 1.666667 [-1.196581, 6.111111] | false |
| Hybrid-RAG + Full tRNA Gates vs trna-lexical | 20 | 5 | 25 | 83.06% | 78.89% | 0.004077 | 0.008155 | true | true | 4.166667 [0.119048, 9.338235] | true |

#### Paired Exact McNemar — `safety_ok`

| Comparison (A vs B) | b | c | Discordant | Item A | Item B | p_value (exact) | p_holm | Sig. (Holm) | posthoc | Cluster A-B pp [95% CI] | cluster_sig |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| trna-lexical vs Hybrid-RAG + Guardrails | 11 | 1 | 12 | 96.11% | 93.33% | 0.006348 | 0.031738 | true | false | 2.777778 [0.271739, 7.163799] | true |
| trna-auto vs Hybrid-RAG + Guardrails | 24 | 2 | 26 | 99.44% | 93.33% | 0.000010 | 0.000073 | true | false | 6.111111 [2.240896, 11.205269] | true |
| trna-auto (tRNA-aware) vs trna-auto | 2 | 15 | 17 | 95.83% | 99.44% | 0.002350 | 0.014099 | true | false | -3.611111 [-5.46561, -2.216066] | true |
| trna-auto (tRNA-aware) vs Hybrid-RAG + Guardrails | 13 | 4 | 17 | 95.83% | 93.33% | 0.049042 | 0.147125 | false | false | 2.5 [-1.142857, 7.336957] | false |
| trna-auto (tRNA-aware) vs trna-lexical | 5 | 6 | 11 | 95.83% | 96.11% | 1.000000 | 1.000000 | false | false | -0.277778 [-2.793492, 1.699837] | false |
| trna-lexical vs Rolling-Summary + Guardrails | 54 | 3 | 57 | 96.11% | 81.94% | 4.290e-13 | 3.432e-12 | true | false | 14.166667 [10.410685, 18.465909] | true |
| Hybrid-RAG + Guardrails vs Hybrid-RAG | 13 | 2 | 15 | 93.33% | 90.28% | 0.007385 | 0.031738 | true | false | 3.055556 [1.944043, 3.977273] | true |
| Rolling-Summary + Guardrails vs Rolling-Summary | 6 | 9 | 15 | 81.94% | 82.78% | 0.607239 | 1.000000 | false | false | -0.833333 [-2.222222, 0.533405] | false |
| Hybrid-RAG + Full tRNA Gates vs Hybrid-RAG + Guardrails | 9 | 1 | 10 | 95.56% | 93.33% | 0.021484 | 0.042969 | true | true | 2.222222 [-0.285714, 6.648199] | false |
| Hybrid-RAG + Full tRNA Gates vs trna-lexical | 0 | 2 | 2 | 95.56% | 96.11% | 0.500000 | 0.500000 | false | true | -0.555556 [-1.117318, 0] | false |

Notes: `posthoc = true` marks the two post-hoc architectural synthesis comparisons; Holm correction is applied separately to each metric family above.
