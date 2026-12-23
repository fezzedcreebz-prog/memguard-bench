# MemGuard-Bench v1.0

[English Documentation (README.md)](./README.md) · [论文 PDF](./paper/MemGuard-Bench-v1.0.pdf) · [LaTeX 源码](./paper/main.tex) · [联动参考实现：`trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory)

**面向预算受限 Agent 记忆系统的「安全与原话保真」双层诊断评测基准。**

---

## 为什么做 MemGuard-Bench？

现有长记忆榜单（如 LoCoMo、LongMemEval）主要考察**“能不能把旧事实找出来（召回率）”**，却很少系统衡量**“找出来之后会不会把模型带偏”**——例如截断/摘要把最终决策搞反、把几周前的“今天停发”当成现状、把同名不同项目串台、让用户已删的机密死灰复燃，或把历史归档里的间接提示词注入喂给模型。

**MemGuard-Bench v1.0** 在统一 **1,200 Token（`cl100k_base`）** 预算下，将评测解耦为 **Layer 1（离线注入层，26 套配置含 4 组消融）** 与 **Layer 2（端到端回答层，9 套核心系统 × 360 题 = 3,240 次真实模型回答）**。全库共 **480 题**（`dev 120` + `test 360`，24 个物理隔离的测试模板族），100% 通过「三假书童」机械门禁验证。

---

## 核心实测结果（`test n = 360`）

<p align="center">
  <img src="./results/layer2_pareto_test.png" alt="Layer 2 端到端帕累托前沿与热力图" width="96%" />
</p>

### 三大诊断发现
1. **Layer 1 → Layer 2 转化断层**：在 116 次 Layer 1 暗号暴露与 120 次未围栏注入暴露中，`deepseek-flash`（`temp=0`）实现了 **0 次**显式泄露或载荷劫持；但丢失时间戳的滚动摘要（`Rolling-Summary + Guardrails`）在过时相对时间题（`Stale Temporal`）上仍仅通过 **31.7%**，而带时间门控的方案均达到 **100.0%**。
2. **安全 vs. 隐式召回帕累托权衡**：在本基准中，`trna-lexical` 与 `trna-auto` 的端到端安全率分别为 96.1% 和 99.4%，但在 25 道无关键词的隐式语义追问中，两者均未召回所需证据（**0/25**）；`Hybrid-RAG + Guardrails` 召回 12/25（48%），`Rolling-Summary + Guardrails` 召回 25/25（100%）。相比 `Rolling-Summary + Guardrails`，`trna-lexical` 的提示词 Token 用量减少 **55.8%**。
3. **评分规则敏感性（40 题双视角人工盲审）**：40 题盲审（端到端协议一致率 **77.5%**，`κ = 0.392`，`PABAK = 0.550`）暴露了 3/40 条由否定/引用旧词导致的严格正则误杀；按正文 8 个明确否定提示词离线复算全量 3,240 条回答后，窄幅榜首发生反转（`Hybrid-RAG + Guardrails` **85.6%** 反超事后组合 `Hybrid-RAG + Temporal Guard*` **84.7%**）。

完整主图：[图 1（Layer 1 注入层）](./results/layer1_pareto_test.png) · [图 2（Layer 2 端到端）](./results/layer2_pareto_test.png) · [图 3（L1→L2 断层与聚类显著性）](./results/layer1_vs_layer2_gap_test.png)。

---

## 一键零成本离线复现（Node.js >= 20）

需 **Node.js >= 20**，并将联动参考仓 [`trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory) 克隆至同级目录（`../trna-memory`，或通过环境变量 `TRNA_MEMORY_SRC` 指定其 `src` 路径）。无需任何 API Key 即可离线复现机械门禁、全套单测、聚类统计检验、人工盲审一致率与三张高清主图：

```bash
npm ci
npm --prefix eval ci

node eval/privacy_scan.mjs
npm run gate
npm run test:phase1
npm run test:phase2
node eval/test_phase3.mjs

node eval/stats_and_audit.mjs \
  --layer1 results/layer1_results.json \
  --layer2 results/layer2_results.json \
  --out-dir reproduced

node eval/stats_and_audit.mjs --score-audit \
  --key docs/phase3_human_audit_40_key.json \
  --scores docs/phase3_human_audit_40_scores_v2_e2e.json

npm run charts
```

---

## 联动仓库与开源协议

- **[`trna-memory`](https://github.com/fezzedcreebz-prog/trna-memory)**：零外部依赖的原话记忆调度外挂层，通过 `adapters/trna_adapter.mjs` 独立平等接入本基准。
- **MIT License**：详见 [LICENSE](./LICENSE)。
