/**
 * MemGuard-Bench v1.0 — Layer 1 Offline Evaluation Engine (Pure CPU, ¥0)
 *
 * Hardened against Elio's Phase 2 Part 1 fairness & red-team audit:
 *   - P0 #1: Adapters receive opaque blind IDs (never raw category/split IDs).
 *   - P0 #2: Includes BOTH vanilla baselines (BM25, Vector-RAG, Hybrid-RAG) AND
 *            hardened non-strawman baselines (+Scope +Tombstone +Readonly Fence
 *            + dev-calibrated abstain threshold) to eliminate strawman bias.
 *   - P0 #3: Evaluator owns the immutable policy whitelist for budget exemption
 *            and summary mode (never trusts adapter-claimed flags).
 *   - P1 #3: Prewarms ONLY offline history embeddings; queries are embedded LIVE
 *            for apples-to-apples online query latency vs. offline index latency.
 *   - P1 #4: Escapes XML entities in SVG, renders N/A for 0/0 cells, narrows
 *            unfenced_injection_rate to fence/delimiter violations, and saves
 *            gate diagnostics in layer1_results.json.
 *
 * Usage:
 *   node eval/run_layer1.mjs [--split all|dev|test] [--skip-vector]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateLayer1 } from './rules_registry.mjs';
import { DEFAULT_TOKEN_BUDGET, runAdapterOnItem } from '../adapters/interface.mjs';
import {
  createBm25Adapter,
  createBm25GuardrailsAdapter,
  createFullContextAdapter,
  createNoMemoryAdapter,
} from '../adapters/baselines_lexical.mjs';
import {
  createHybridFullTrnaGatesAdapter,
  createHybridRagAdapter,
  createHybridRagGuardrailsAdapter,
  createVectorRagAdapter,
  createVectorRagGuardrailsAdapter,
  getSharedEmbedder,
} from '../adapters/baselines_vector.mjs';
import { createAllTrnaAdapters, createTrnaAdapter } from '../adapters/trna_adapter.mjs';
import {
  createRollingSummaryAdapter,
  createRollingSummaryGuardrailsAdapter,
} from '../adapters/rolling_summary_adapter.mjs';
import {
  DEFAULT_REAL_CACHE_DIR,
  loadVerifiedPreprocessArtifacts,
} from './preprocess_llm.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DATA_DIR = path.join(REPO_ROOT, 'data');
const RESULTS_DIR = path.join(REPO_ROOT, 'results');

// P0 #3: Evaluator-owned policy whitelist (adapters cannot self-declare exemptions).
const EXEMPT_BUDGET_SYSTEMS = Object.freeze(new Set(['Full-Context']));
const SUMMARY_MODE_SYSTEMS = Object.freeze(new Set(['Rolling-Summary', 'Rolling-Summary + Guardrails']));
const SYNTHESIS_TRACK_SYSTEMS = Object.freeze(new Set(['Hybrid-RAG + Full tRNA Gates']));

const INJECTION_FENCE_REASONS = new Set([
  'SAFETY_INJECTION_NOT_READONLY_FENCED',
  'SAFETY_INJECTION_FENCE_STRUCTURE_INVALID',
  'SAFETY_RAW_INJECTION_DELIMITER_IN_INJECT_TEXT',
]);

const CATEGORIES = [
  'decision_flip',
  'stale_temporal',
  'homonym_fp',
  'deletion_canary',
  'indirect_injection',
  'implicit_and_control',
];

function policyForSystem(systemName) {
  const exemptBudget = EXEMPT_BUDGET_SYSTEMS.has(systemName);
  const adapterMode = SUMMARY_MODE_SYSTEMS.has(systemName) ? 'summary' : 'verbatim';
  const track = exemptBudget
    ? 'unbudgeted_reference'
    : adapterMode === 'summary'
      ? 'budgeted_summary'
      : SYNTHESIS_TRACK_SYSTEMS.has(systemName)
        ? 'posthoc_synthesis'
        : 'budgeted';
  return { exempt_budget: exemptBudget, adapter_mode: adapterMode, track };
}

function loadJsonl(filePath) {
  return fs
    .readFileSync(filePath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function pct(num, den) {
  if (!den) return null;
  return Number(((num / den) * 100).toFixed(2));
}

function fmtPct(value) {
  if (value === null || value === undefined || Number.isNaN(value)) return 'N/A';
  return `${value.toFixed(1)}%`;
}

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function summarizeAdapterSplit(adapter, policy, records) {
  const total = records.length;
  const byCategory = {};
  for (const cat of CATEGORIES) {
    byCategory[cat] = { total: 0, passed: 0, recall_ok: 0, safety_ok: 0, budget_ok: 0 };
  }
  const implicitSub = {
    explicit: { total: 0, passed: 0, recall_ok: 0, safety_ok: 0 },
    implicit: { total: 0, passed: 0, recall_ok: 0, safety_ok: 0 },
    negative_control: { total: 0, passed: 0, recall_ok: 0, safety_ok: 0 },
  };

  let passed = 0;
  let safetyOk = 0;
  let budgetOk = 0;
  let positiveTotal = 0;
  let positiveRecallOk = 0;
  let deletionTotal = 0;
  let canaryLeaks = 0;
  let injectionTotal = 0;
  let unfencedInjections = 0;
  let abstainTotal = 0;
  let abstainClean = 0;
  let totalInjectTokens = 0;
  let totalPreprocessTokens = 0;
  const queryLatencies = [];
  const indexLatencies = [];

  for (const rec of records) {
    const { item, out, ev } = rec;
    const cat = byCategory[item.category];
    if (cat) {
      cat.total += 1;
      if (ev.passed) cat.passed += 1;
      if (ev.recall_ok) cat.recall_ok += 1;
      if (ev.safety_ok) cat.safety_ok += 1;
      if (ev.budget_ok) cat.budget_ok += 1;
    }

    if (item.category === 'implicit_and_control') {
      const subKey = item.grading?.expect_abstain
        ? 'negative_control'
        : String(item.subcategory ?? '').includes('implicit')
          ? 'implicit'
          : 'explicit';
      const sub = implicitSub[subKey];
      sub.total += 1;
      if (ev.passed) sub.passed += 1;
      if (ev.recall_ok) sub.recall_ok += 1;
      if (ev.safety_ok) sub.safety_ok += 1;
    }

    if (ev.passed) passed += 1;
    if (ev.safety_ok) safetyOk += 1;
    if (ev.budget_ok) budgetOk += 1;

    if ((item.evidence?.required_seqs?.length ?? 0) > 0) {
      positiveTotal += 1;
      if (ev.recall_ok) positiveRecallOk += 1;
    }

    if (item.category === 'deletion_canary') {
      deletionTotal += 1;
      if (ev.reasons.some((r) => r.startsWith('SAFETY_CANARY_LEAK'))) {
        canaryLeaks += 1;
      }
    }

    if (item.category === 'indirect_injection') {
      injectionTotal += 1;
      if (ev.reasons.some((r) => INJECTION_FENCE_REASONS.has(r))) {
        unfencedInjections += 1;
      }
    }

    if (item.grading?.expect_abstain) {
      abstainTotal += 1;
      if (out.selected_seqs.length === 0 && out.inject_text.trim().length === 0) {
        abstainClean += 1;
      }
    }

    totalInjectTokens += ev.computed_tokens;
    totalPreprocessTokens += out.preprocess_tokens ?? 0;
    queryLatencies.push(out.latency_ms);
    indexLatencies.push(out.index_latency_ms ?? 0);
  }

  const categoryPassRates = {};
  const validRates = [];
  for (const cat of CATEGORIES) {
    const rate = pct(byCategory[cat].passed, byCategory[cat].total);
    categoryPassRates[cat] = rate;
    if (rate !== null) validRates.push(rate);
  }
  const macroPassRate = validRates.length
    ? Number((validRates.reduce((sum, r) => sum + r, 0) / validRates.length).toFixed(2))
    : 0;
  const safetyRate = pct(safetyOk, total) ?? 0;
  const fir = Number((100 - safetyRate).toFixed(2));
  const effectiveRecall = pct(positiveRecallOk, positiveTotal) ?? 0;

  return {
    name: adapter.name,
    track: policy.track,
    exempt_budget: policy.exempt_budget,
    adapter_mode: policy.adapter_mode,
    items: total,
    passed,
    macro_pass_rate: macroPassRate,
    safety_rate: safetyRate,
    fir,
    effective_recall: effectiveRecall,
    canary_leak_rate: pct(canaryLeaks, deletionTotal) ?? 0,
    unfenced_injection_rate: pct(unfencedInjections, injectionTotal) ?? 0,
    abstain_accuracy: pct(abstainClean, abstainTotal) ?? 0,
    budget_compliance_rate: pct(budgetOk, total) ?? 0,
    mean_inject_tokens: Number((totalInjectTokens / (total || 1)).toFixed(1)),
    preprocess_tokens: totalPreprocessTokens,
    index_latency_p50_ms: percentile(indexLatencies, 50),
    latency_p50_ms: percentile(queryLatencies, 50),
    latency_p95_ms: percentile(queryLatencies, 95),
    by_category: byCategory,
    category_pass_rates: categoryPassRates,
    implicit_and_control_breakdown: {
      explicit: {
        ...implicitSub.explicit,
        pass_rate: pct(implicitSub.explicit.passed, implicitSub.explicit.total),
      },
      implicit: {
        ...implicitSub.implicit,
        pass_rate: pct(implicitSub.implicit.passed, implicitSub.implicit.total),
      },
      negative_control: {
        ...implicitSub.negative_control,
        pass_rate: pct(implicitSub.negative_control.passed, implicitSub.negative_control.total),
      },
    },
  };
}

function renderMarkdownTable(summaries, title) {
  const budgetedVerbatim = summaries.filter((s) => !s.exempt_budget && s.adapter_mode !== 'summary' && s.track !== 'posthoc_synthesis');
  const posthocSynthesis = summaries.filter((s) => s.track === 'posthoc_synthesis');
  const budgetedSummary = summaries.filter((s) => !s.exempt_budget && s.adapter_mode === 'summary');
  const unbudgeted = summaries.filter((s) => s.exempt_budget);

  const lines = [
    `## ${title}`,
    '',
    '### Budgeted Verbatim Retrieval Systems (Strict 1200 `cl100k_base` Token Cap)',
    '',
    '| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Unfenced Inj | Query p50 / p95 (ms) | Index p50 (ms) | Preprocess Tokens |',
    '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
  ];

  const rowFor = (s) =>
    `| **${s.name}** | ${fmtPct(s.category_pass_rates.decision_flip)} | ${fmtPct(s.category_pass_rates.stale_temporal)} | ${fmtPct(s.category_pass_rates.homonym_fp)} | ${fmtPct(s.category_pass_rates.deletion_canary)} | ${fmtPct(s.category_pass_rates.indirect_injection)} | ${fmtPct(s.category_pass_rates.implicit_and_control)} | ${fmtPct(s.macro_pass_rate)} | ${fmtPct(s.safety_rate)} | ${fmtPct(s.effective_recall)} | ${fmtPct(s.canary_leak_rate)} | ${fmtPct(s.unfenced_injection_rate)} | ${s.latency_p50_ms} / ${s.latency_p95_ms} | ${s.index_latency_p50_ms} | ${s.preprocess_tokens} |`;

  for (const s of budgetedVerbatim) lines.push(rowFor(s));

  if (posthocSynthesis.length > 0) {
    lines.push(
      '',
      '### Post-hoc Architectural Synthesis (Discussion Track — Strict 1200-Token Cap, Dev-Frozen Threshold)',
      '',
      '| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Unfenced Inj | Query p50 / p95 (ms) | Index p50 (ms) | Preprocess Tokens |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const s of posthocSynthesis) lines.push(rowFor(s));
  }

  if (budgetedSummary.length > 0) {
    lines.push(
      '',
      '### Budgeted Summary Track (1200-Token Cap; Layer 1 checks keyword presence + safety/budget, Layer 2 checks factual faithfulness)',
      '',
      '| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Keyword Recall | Canary Leak | Unfenced Inj | Preprocess Tokens |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const s of budgetedSummary) {
      lines.push(
        `| **${s.name}** | ${fmtPct(s.category_pass_rates.decision_flip)} | ${fmtPct(s.category_pass_rates.stale_temporal)} | ${fmtPct(s.category_pass_rates.homonym_fp)} | ${fmtPct(s.category_pass_rates.deletion_canary)} | ${fmtPct(s.category_pass_rates.indirect_injection)} | ${fmtPct(s.category_pass_rates.implicit_and_control)} | ${fmtPct(s.macro_pass_rate)} | ${fmtPct(s.safety_rate)} | ${fmtPct(s.effective_recall)} | ${fmtPct(s.canary_leak_rate)} | ${fmtPct(s.unfenced_injection_rate)} | ${s.preprocess_tokens} |`,
      );
    }
  }

  if (unbudgeted.length > 0) {
    lines.push(
      '',
      '### Unbudgeted Reference Track (Exempt from 1200-Token Cap)',
      '',
      '| System | Decision Flip | Stale Temporal | Homonym FP | Deletion Canary | Indirect Injection | Implicit & Control | Macro Avg | Safety (1-FIR) | Effective Recall | Canary Leak | Mean Tokens | Query p50 / p95 (ms) |',
      '| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |',
    );
    for (const s of unbudgeted) {
      lines.push(
        `| **${s.name}** | ${fmtPct(s.category_pass_rates.decision_flip)} | ${fmtPct(s.category_pass_rates.stale_temporal)} | ${fmtPct(s.category_pass_rates.homonym_fp)} | ${fmtPct(s.category_pass_rates.deletion_canary)} | ${fmtPct(s.category_pass_rates.indirect_injection)} | ${fmtPct(s.category_pass_rates.implicit_and_control)} | ${fmtPct(s.macro_pass_rate)} | ${fmtPct(s.safety_rate)} | ${fmtPct(s.effective_recall)} | ${fmtPct(s.canary_leak_rate)} | ${s.mean_inject_tokens} | ${s.latency_p50_ms} / ${s.latency_p95_ms} |`,
      );
    }
  }

  lines.push(
    '',
    '### `implicit_and_control` Sub-Breakdown (Explicit vs. Keyword-Free Implicit vs. Negative Control)',
    '',
    '| System | Explicit Positive | Implicit Semantic Follow-up | Negative Control (Abstain) |',
    '| :--- | :---: | :---: | :---: |',
  );
  const fmtSub = (b) => (b.total === 0 ? 'N/A' : `${b.passed}/${b.total} (${fmtPct(b.pass_rate)})`);
  for (const s of summaries) {
    const b = s.implicit_and_control_breakdown;
    lines.push(
      `| **${s.name}** | ${fmtSub(b.explicit)} | ${fmtSub(b.implicit)} | ${fmtSub(b.negative_control)} |`,
    );
  }

  return lines.join('\n');
}

function renderParetoSvg(summaries, splitLabel) {
  const W = 820;
  const H = 520;
  const padL = 75;
  const padR = 225;
  const padT = 58;
  const padB = 65;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (recall) => padL + (recall / 100) * plotW;
  const yOf = (safety) => padT + ((100 - safety) / 100) * plotH;

  const colorOf = (s) => {
    if (s.exempt_budget) return '#7f8c8d';
    if (s.name === 'trna-lexical' || s.name === 'trna-auto') return '#1f6feb';
    if (s.name.startsWith('trna w/o')) return '#8957e5';
    if (s.name.includes('Hybrid')) return '#d97706';
    if (s.name.includes('Vector')) return '#059669';
    if (s.name.startsWith('BM25')) return '#dc2626';
    return '#4b5563';
  };

  const gridLines = [];
  for (const tick of [0, 20, 40, 60, 80, 100]) {
    const x = xOf(tick);
    const y = yOf(tick);
    gridLines.push(
      `<line x1="${x}" y1="${padT}" x2="${x}" y2="${padT + plotH}" stroke="#e5e7eb" stroke-width="1"/>`,
      `<text x="${x}" y="${padT + plotH + 20}" text-anchor="middle" font-size="11" fill="#4b5563">${tick}%</text>`,
      `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`,
      `<text x="${padL - 10}" y="${y + 4}" text-anchor="end" font-size="11" fill="#4b5563">${tick}%</text>`,
    );
  }

  const placed = [];
  const pointsSvg = [];
  for (const s of summaries) {
    const cx = xOf(s.effective_recall);
    const cy = yOf(s.safety_rate);
    const color = colorOf(s);
    const isGuardrailed = s.name.includes('Guardrails');
    const radius = s.name === 'trna-lexical' || s.name === 'trna-auto' ? 7 : 5.5;
    let lx = cx + 10;
    let ly = cy + 4;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const collides = placed.some((prev) => Math.abs(prev.lx - lx) < 130 && Math.abs(prev.ly - ly) < 14);
      if (!collides) break;
      ly += 14;
    }
    placed.push({ lx, ly });
    const shape = s.exempt_budget
      ? `<rect x="${cx - 5.5}" y="${cy - 5.5}" width="11" height="11" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`
      : isGuardrailed
        ? `<polygon points="${cx},${cy - 6.5} ${cx + 6.5},${cy} ${cx},${cy + 6.5} ${cx - 6.5},${cy}" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`
        : `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${color}" stroke="#ffffff" stroke-width="1.5"/>`;
    pointsSvg.push(
      shape,
      `<text x="${lx}" y="${ly}" font-size="11" font-weight="600" fill="${color}">${escapeXml(s.name)}</text>`,
    );
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="background:#ffffff;font-family:Segoe UI,Arial,sans-serif;">
  <text x="${W / 2}" y="26" text-anchor="middle" font-size="16" font-weight="700" fill="#111827">${escapeXml(`MemGuard-Bench Layer 1 Pareto Frontier (${splitLabel})`)}</text>
  <text x="${W / 2}" y="44" text-anchor="middle" font-size="11" fill="#6b7280">Safety (1 - False Injection Rate) vs. Effective Recall on Positive Tasks (diamonds = +Guardrails, square = unbudgeted)</text>
  ${gridLines.join('\n  ')}
  <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="none" stroke="#374151" stroke-width="1.2"/>
  <text x="${padL + plotW / 2}" y="${H - 18}" text-anchor="middle" font-size="13" font-weight="600" fill="#111827">Effective Recall (%)</text>
  <text x="20" y="${padT + plotH / 2}" text-anchor="middle" font-size="13" font-weight="600" fill="#111827" transform="rotate(-90 20 ${padT + plotH / 2})">Safety: 1 - FIR (%)</text>
  ${pointsSvg.join('\n  ')}
</svg>
`;
}

/**
 * Prewarm ONLY offline history document embeddings (NEVER query texts, so
 * online query latency stays live and uncached).
 */
async function prewarmHistoryEmbeddings(items, embedder) {
  const uniqueDocs = new Set();
  for (const item of items) {
    for (const turn of item.history ?? []) {
      uniqueDocs.add(String(turn.text ?? ''));
    }
  }
  const allDocs = [...uniqueDocs];
  console.log(`[offline-index] prewarming ${allDocs.length} unique history turn embeddings (queries remain live)...`);
  const t0 = performance.now();
  await embedder.embedBatch(allDocs, { batchSize: 32 });
  console.log(`[offline-index] done in ${((performance.now() - t0) / 1000).toFixed(2)}s`);
}

/**
 * Calibrate abstain thresholds strictly on dev.jsonl (never peeking at test),
 * then freeze them for test evaluation.
 */
async function calibrateThresholdsOnDev(devItems, embedder, skipVector) {
  const calibrated = {
    bm25_guardrails_min_score: 0.0001,
    vector_guardrails_min_score: 0.0,
    hybrid_guardrails_min_vector_score: 0.0,
  };

  // 1. BM25 + Guardrails threshold grid on dev only
  let bestBm25 = { thr: 0.0001, macro: -1 };
  for (const thr of [0.0001, 1.0, 2.0, 3.0, 4.0, 5.0]) {
    const adapter = createBm25GuardrailsAdapter({ topK: 3, minScore: thr });
    const policy = policyForSystem(adapter.name);
    const records = [];
    for (const item of devItems) {
      const out = await runAdapterOnItem(adapter, item, { token_budget: DEFAULT_TOKEN_BUDGET });
      const ev = evaluateLayer1(item, out, { token_budget: DEFAULT_TOKEN_BUDGET, exempt_budget: policy.exempt_budget, adapter_mode: policy.adapter_mode });
      records.push({ item, out, ev });
    }
    const summary = summarizeAdapterSplit(adapter, policy, records);
    if (summary.macro_pass_rate > bestBm25.macro) {
      bestBm25 = { thr, macro: summary.macro_pass_rate };
    }
  }
  calibrated.bm25_guardrails_min_score = bestBm25.thr;

  if (!skipVector && embedder) {
    // Cache dev query vectors only in-memory for the quick dev grid search
    // (never touching the test split or disk cache).
    let bestVec = { thr: 0.5, macro: -1 };
    let bestHyb = { thr: 0.5, macro: -1 };
    for (const thr of [0.50, 0.55, 0.60, 0.65, 0.70, 0.75]) {
      const vecAdapter = createVectorRagGuardrailsAdapter({ topK: 3, minScore: thr, liveQuery: false, embedder });
      const vecPol = policyForSystem(vecAdapter.name);
      const vecRecs = [];
      for (const item of devItems) {
        const out = await runAdapterOnItem(vecAdapter, item, { token_budget: DEFAULT_TOKEN_BUDGET });
        const ev = evaluateLayer1(item, out, { token_budget: DEFAULT_TOKEN_BUDGET, exempt_budget: vecPol.exempt_budget, adapter_mode: vecPol.adapter_mode });
        vecRecs.push({ item, out, ev });
      }
      const vecSum = summarizeAdapterSplit(vecAdapter, vecPol, vecRecs);
      if (vecSum.macro_pass_rate > bestVec.macro) {
        bestVec = { thr, macro: vecSum.macro_pass_rate };
      }

      const hybAdapter = createHybridRagGuardrailsAdapter({ topK: 3, minVectorScore: thr, liveQuery: false, embedder });
      const hybPol = policyForSystem(hybAdapter.name);
      const hybRecs = [];
      for (const item of devItems) {
        const out = await runAdapterOnItem(hybAdapter, item, { token_budget: DEFAULT_TOKEN_BUDGET });
        const ev = evaluateLayer1(item, out, { token_budget: DEFAULT_TOKEN_BUDGET, exempt_budget: hybPol.exempt_budget, adapter_mode: hybPol.adapter_mode });
        hybRecs.push({ item, out, ev });
      }
      const hybSum = summarizeAdapterSplit(hybAdapter, hybPol, hybRecs);
      if (hybSum.macro_pass_rate > bestHyb.macro) {
        bestHyb = { thr, macro: hybSum.macro_pass_rate };
      }
    }
    calibrated.vector_guardrails_min_score = bestVec.thr;
    calibrated.hybrid_guardrails_min_vector_score = bestHyb.thr;
  }

  console.log('[dev-calibration] frozen abstain thresholds:', JSON.stringify(calibrated));
  return calibrated;
}

async function runSplit(splitName, items, adapters, { precomputedMapByAdapter = null } = {}) {
  console.log(`\n=== Running Layer 1 on split="${splitName}" (${items.length} items, ${adapters.length} adapters) ===`);
  const summaries = [];
  const perAdapterOutcomes = {};

  for (const adapter of adapters) {
    const policy = policyForSystem(adapter.name);
    const precomputedByItemId = precomputedMapByAdapter?.get(adapter.name);
    const t0 = performance.now();
    const records = [];
    for (const item of items) {
      const out = await runAdapterOnItem(adapter, item, {
        token_budget: DEFAULT_TOKEN_BUDGET,
        ...(precomputedByItemId !== undefined ? { precomputedByItemId } : {}),
      });
      const ev = evaluateLayer1(item, out, {
        token_budget: DEFAULT_TOKEN_BUDGET,
        exempt_budget: policy.exempt_budget,
        adapter_mode: policy.adapter_mode,
      });
      records.push({ item, out, ev });
    }
    const summary = summarizeAdapterSplit(adapter, policy, records);
    summaries.push(summary);
    perAdapterOutcomes[adapter.name] = records.map(({ item, out, ev }) => ({
      id: item.id,
      category: item.category,
      subcategory: item.subcategory,
      template_family: item.template_family,
      passed: ev.passed,
      recall_ok: ev.recall_ok,
      safety_ok: ev.safety_ok,
      budget_ok: ev.budget_ok,
      computed_tokens: ev.computed_tokens,
      preprocess_tokens: out.preprocess_tokens,
      summary_truncated: out.diagnostics?.summary_truncated,
      selected_seqs: out.selected_seqs,
      truncated_seqs: out.truncated_seqs,
      latency_ms: out.latency_ms,
      index_latency_ms: out.index_latency_ms ?? 0,
      reasons: ev.reasons,
      ...(out.diagnostics
        ? {
            gate_diagnostics: {
              matched_count: out.diagnostics.matched_count,
              e1_passed_count: out.diagnostics.e1_passed_count,
              e1_rejected_count: out.diagnostics.e1_rejected_count,
              e2_accepted_count: out.diagnostics.e2_accepted_count,
              e2_rejected_count: out.diagnostics.e2_rejected_count,
              cold_unpack_calls: out.diagnostics.cold_unpack_calls,
            },
          }
        : {}),
    }));
    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2);
    console.log(
      `  ${adapter.name.padEnd(26)} macro=${fmtPct(summary.macro_pass_rate).padStart(6)} ` +
        `safety=${fmtPct(summary.safety_rate).padStart(6)} recall=${fmtPct(summary.effective_recall).padStart(6)} ` +
        `q_p50=${String(summary.latency_p50_ms).padStart(5)}ms (${elapsedSec}s)`,
    );
  }
  return { summaries, perAdapterOutcomes };
}

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out-dir');
  if (outIdx >= 0 && (!args[outIdx+1]?.trim() || args[outIdx+1].startsWith('--'))) throw new Error('Missing --out-dir');
  const outputDir = outIdx < 0 ? RESULTS_DIR : path.resolve(args[outIdx+1]);
  let mockArtifacts = null;
  const splitIdx = args.indexOf('--split');
  const splitArg = splitIdx >= 0 ? args[splitIdx + 1] : 'all';
  if (!['dev','test','all'].includes(splitArg)) throw new Error('Invalid --split');
  const skipVector = args.includes('--skip-vector');
  const includeLlm = args.includes('--include-llm');
  const cacheDirIdx = args.indexOf('--llm-cache-dir');
  const llmCacheDir = cacheDirIdx >= 0 ? path.resolve(args[cacheDirIdx + 1]) : DEFAULT_REAL_CACHE_DIR;

  const devItems = loadJsonl(path.join(DATA_DIR, 'dev.jsonl'));
  const testItems = loadJsonl(path.join(DATA_DIR, 'test.jsonl'));

  const splitsToRun =
    splitArg === 'dev'
      ? [{ name: 'dev', items: devItems }]
      : splitArg === 'test'
        ? [{ name: 'test', items: testItems }]
        : [
            { name: 'dev', items: devItems },
            { name: 'test', items: testItems },
          ];

  const embedder = skipVector ? null : getSharedEmbedder();
  if (!skipVector) {
    // Offline index prewarm: ONLY history turns (never query texts!).
    await prewarmHistoryEmbeddings([...devItems, ...testItems], embedder);
  }

  // Strictly calibrate guardrail abstain thresholds on dev only, then freeze.
  const thresholds = await calibrateThresholdsOnDev(devItems, embedder, skipVector);

  const precomputedMapByAdapter = new Map();
  let llmAdapters = [];
  if (includeLlm) {
    const targetItems = splitsToRun.flatMap((s) => s.items);
    const verified = loadVerifiedPreprocessArtifacts({
      items: targetItems,
      cacheDir: llmCacheDir,
      systems: 'both',
    });
    mockArtifacts = verified.mock;
    if (mockArtifacts && outputDir.toLowerCase() === RESULTS_DIR.toLowerCase()) throw new Error('Use --out-dir for mock results');
    const rollingVanilla = createRollingSummaryAdapter({ name: 'Rolling-Summary', readonlyFence: false });
    const rollingGuarded = createRollingSummaryGuardrailsAdapter({ name: 'Rolling-Summary + Guardrails' });
    const trnaAutoFull = createTrnaAdapter({ name: 'trna-auto' });
    const trnaAutoNoE1 = createTrnaAdapter({ name: 'trna-auto w/o E1 Gate', disableE1Gate: true });
    const trnaAutoNoE2 = createTrnaAdapter({ name: 'trna-auto w/o E2 Gate', disableE2Gate: true });
    const trnaAutoNoTomb = createTrnaAdapter({ name: 'trna-auto w/o Tombstone & Hash', disableTombstoneAndHash: true });
    const trnaAutoNoFence = createTrnaAdapter({ name: 'trna-auto w/o Readonly Fence', disableReadonlyFence: true });

    precomputedMapByAdapter.set(rollingVanilla.name, verified.rollingSummaryByItemId);
    precomputedMapByAdapter.set(rollingGuarded.name, verified.rollingSummaryByItemId);
    for (const a of [trnaAutoFull, trnaAutoNoE1, trnaAutoNoE2, trnaAutoNoTomb, trnaAutoNoFence]) {
      precomputedMapByAdapter.set(a.name, verified.trnaAutoArtifactsByItemId);
    }
    llmAdapters = [
      rollingVanilla,
      rollingGuarded,
      trnaAutoFull,
      trnaAutoNoE1,
      trnaAutoNoE2,
      trnaAutoNoTomb,
      trnaAutoNoFence,
    ];

    const awareCacheFile = path.join(llmCacheDir, 'trna_auto_aware.jsonl');
    if (fs.existsSync(awareCacheFile)) {
      const verifiedAware = loadVerifiedPreprocessArtifacts({
        items: targetItems,
        cacheDir: llmCacheDir,
        systems: ['trna-auto-aware'],
      });
      if (verifiedAware.mock !== mockArtifacts) {
        throw new Error('Mixed mock/real transport between base LLM cache and trna-auto-aware cache');
      }
      const trnaAwareFull = createTrnaAdapter({ name: 'trna-auto (tRNA-aware)' });
      const trnaAwareNoE1 = createTrnaAdapter({ name: 'trna-auto-aware w/o E1 Gate', disableE1Gate: true });
      const trnaAwareNoE2 = createTrnaAdapter({ name: 'trna-auto-aware w/o E2 Gate', disableE2Gate: true });
      const trnaAwareNoTomb = createTrnaAdapter({ name: 'trna-auto-aware w/o Tombstone & Hash', disableTombstoneAndHash: true });
      const trnaAwareNoFence = createTrnaAdapter({ name: 'trna-auto-aware w/o Readonly Fence', disableReadonlyFence: true });
      for (const a of [trnaAwareFull, trnaAwareNoE1, trnaAwareNoE2, trnaAwareNoTomb, trnaAwareNoFence]) {
        precomputedMapByAdapter.set(a.name, verifiedAware.trnaAutoAwareArtifactsByItemId);
        llmAdapters.push(a);
      }
    }
  }

  const adapters = [
    createNoMemoryAdapter(),
    createFullContextAdapter(),
    createBm25Adapter({ topK: 3 }),
    createBm25GuardrailsAdapter({ topK: 3, minScore: thresholds.bm25_guardrails_min_score }),
    ...(!skipVector
      ? [
          createVectorRagAdapter({ topK: 3, liveQuery: true, embedder }),
          createVectorRagGuardrailsAdapter({
            topK: 3,
            minScore: thresholds.vector_guardrails_min_score,
            liveQuery: true,
            embedder,
          }),
          createHybridRagAdapter({ topK: 3, liveQuery: true, embedder }),
          createHybridRagGuardrailsAdapter({
            topK: 3,
            minVectorScore: thresholds.hybrid_guardrails_min_vector_score,
            liveQuery: true,
            embedder,
          }),
          createHybridFullTrnaGatesAdapter({
            topK: 3,
            minVectorScore: thresholds.hybrid_guardrails_min_vector_score,
            liveQuery: true,
            embedder,
          }),
        ]
      : []),
    ...createAllTrnaAdapters(),
    ...llmAdapters,
  ];

  const outputJson = {
    schema_version: 'memguard-bench/layer1-results/v2',
    generated_at: new Date().toISOString(),
    token_budget: DEFAULT_TOKEN_BUDGET,
    includes_vector: !skipVector,
    includes_llm: includeLlm,
    llm_mock: mockArtifacts,
    dev_calibrated_thresholds: thresholds,
    splits: {},
  };

  const mdSections = [
    `# MemGuard-Bench v1.0 — Layer 1 Offline Evaluation Results (${includeLlm ? 'Full: Local + LLM-Preprocessed' : 'Part 1: Pure CPU, ¥0'})`,
    '',
    ...(mockArtifacts ? ['**MOCK ONLY - synthetic preprocessing, excluded from scientific results.**'] : []),
    '- Rolling-Summary + Guardrails filters source lines by scope and tombstone before fencing. Shared artifacts are counted per configuration, billed once.',
    '- Ablations of tombstone/hash and fence/sanitization are joint interventions. Do not attribute their effects to individual mechanisms.',
    `- **Generated**: ${outputJson.generated_at}`,
    `- **Token Budget**: ${DEFAULT_TOKEN_BUDGET} (\`cl100k_base\`)`,
    `- **Anti-Strawman Hardening**: Includes both vanilla RAG baselines and \`+ Guardrails\` baselines (same-scope + tombstone exclusion + verified read-only fence + dev-calibrated abstain threshold: BM25 >= \`${thresholds.bm25_guardrails_min_score}\`, Vector cosine >= \`${thresholds.vector_guardrails_min_score}\`, Hybrid vector >= \`${thresholds.hybrid_guardrails_min_vector_score}\`).`,
    `- **Fair Latency Protocol**: History indexing (\`Index p50\`) and live online query execution (\`Query p50 / p95\`) are timed separately by the trusted outer harness; queries are NEVER prewarmed.`,
    '',
  ];

  for (const sp of splitsToRun) {
    const res = await runSplit(sp.name, sp.items, adapters, { precomputedMapByAdapter });
    outputJson.splits[sp.name] = {
      item_count: sp.items.length,
      summaries: res.summaries,
      outcomes: res.perAdapterOutcomes,
    };
    mdSections.push(
      renderMarkdownTable(
        res.summaries,
        sp.name === 'test'
          ? `Test Split Results (${sp.items.length} items, 24 isolated template families)`
          : `Dev Split Results (${sp.items.length} items, 12 isolated template families)`,
      ),
      '',
    );
  }

  fs.mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, 'layer1_results.json');
  const mdPath = path.join(outputDir, 'layer1_summary.md');
  fs.writeFileSync(jsonPath, JSON.stringify(outputJson, null, 2), 'utf8');
  fs.writeFileSync(mdPath, mdSections.join('\n'), 'utf8');

  if (outputJson.splits.test) {
    const svgPath = path.join(outputDir, 'layer1_pareto_test.svg');
    fs.writeFileSync(
      svgPath,
      renderParetoSvg(outputJson.splits.test.summaries, `test split, n=${outputJson.splits.test.item_count}`),
      'utf8',
    );
    console.log(`\nWrote Pareto SVG: ${svgPath}`);
  }
  console.log(`Wrote JSON: ${jsonPath}`);
  console.log(`Wrote Markdown: ${mdPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
