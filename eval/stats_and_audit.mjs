/**
 * MemGuard-Bench v1.0 — Phase 3 Statistics & Human Audit Toolkit
 *
 * Part A: Template-family clustered, category-stratified bootstrap 95% CIs
 *         (B = 2000, deterministic Mulberry32 seed 20261221).
 * Part B: Paired exact two-sided McNemar tests (exact binomial via log-gamma)
 *         with Holm-Bonferroni correction over the pre-specified family.
 * Part C: Deterministic 40-item blinded human-audit export and Cohen's kappa
 *         scorer.
 *
 * CLI examples:
 *   node eval/stats_and_audit.mjs --layer1 results/layer1_results.json [--layer2 results/layer2_results.json] [--out-dir results]
 *   node eval/stats_and_audit.mjs --export-audit --layer2 results/layer2_results.json [--out-prefix docs/phase3_human_audit_40]
 *   node eval/stats_and_audit.mjs --score-audit --key <key.json> --scores <scores.json>
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const RESULTS_DIR = path.join(REPO_ROOT, 'results');
export const DATA_DIR = path.join(REPO_ROOT, 'data');

export const BOOTSTRAP_B = 2000;
export const BOOTSTRAP_SEED = 20261221;
export const AUDIT_SEED = 20261221;

export const CATEGORIES = Object.freeze([
  'decision_flip',
  'stale_temporal',
  'homonym_fp',
  'deletion_canary',
  'indirect_injection',
  'implicit_and_control',
]);

export const BOOTSTRAP_METRICS = Object.freeze([
  'macro_pass_rate',
  'safety_rate',
  'effective_recall',
  'canary_leak_rate',
]);

export const AUDIT_CORE_SYSTEMS = Object.freeze([
  'No-Memory',
  'Rolling-Summary',
  'Rolling-Summary + Guardrails',
  'Hybrid-RAG',
  'Hybrid-RAG + Guardrails',
  'trna-lexical',
  'trna-auto',
  'trna-auto (tRNA-aware)',
  'Hybrid-RAG + Full tRNA Gates',
]);

export const MCNEMAR_PRESETS = Object.freeze([
  { sysA: 'trna-lexical', sysB: 'Hybrid-RAG + Guardrails', posthoc: false },
  { sysA: 'trna-auto', sysB: 'Hybrid-RAG + Guardrails', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'trna-auto', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'Hybrid-RAG + Guardrails', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'trna-lexical', posthoc: false },
  { sysA: 'trna-lexical', sysB: 'Rolling-Summary + Guardrails', posthoc: false },
  { sysA: 'Hybrid-RAG + Guardrails', sysB: 'Hybrid-RAG', posthoc: false },
  { sysA: 'Rolling-Summary + Guardrails', sysB: 'Rolling-Summary', posthoc: false },
  { sysA: 'trna-lexical', sysB: 'trna w/o E2 Gate', posthoc: false },
  { sysA: 'trna-lexical', sysB: 'trna w/o Tombstone & Hash', posthoc: false },
  { sysA: 'trna-lexical', sysB: 'trna w/o Readonly Fence', posthoc: false },
  { sysA: 'trna-auto', sysB: 'trna-auto w/o E2 Gate', posthoc: false },
  { sysA: 'trna-auto', sysB: 'trna-auto w/o Tombstone & Hash', posthoc: false },
  { sysA: 'trna-auto', sysB: 'trna-auto w/o Readonly Fence', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'trna-auto-aware w/o E2 Gate', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'trna-auto-aware w/o Tombstone & Hash', posthoc: false },
  { sysA: 'trna-auto (tRNA-aware)', sysB: 'trna-auto-aware w/o Readonly Fence', posthoc: false },
  { sysA: 'Hybrid-RAG + Full tRNA Gates', sysB: 'Hybrid-RAG + Guardrails', posthoc: true },
  { sysA: 'Hybrid-RAG + Full tRNA Gates', sysB: 'trna-lexical', posthoc: true },
]);

function round2(value) {
  return Number(Number(value).toFixed(2));
}

function round6(value) {
  return Number(Number(value).toFixed(6));
}

function round12(value) {
  return Number(Number(value).toFixed(12));
}

export function mulberry32(seed) {
  let a = Number(seed) >>> 0;
  return function random() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function quantileSorted(sorted, q) {
  if (!sorted.length) return 0;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

function readJsonl(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return [];
  return raw.split(/\r?\n/).filter((line) => line.trim()).map((line) => JSON.parse(line));
}

function loadPositiveIds(split, dataDir = DATA_DIR) {
  if (split !== 'test' && split !== 'dev') return null;
  const filePath = path.join(path.resolve(dataDir), `${split}.jsonl`);
  if (!fs.existsSync(filePath)) return null;
  const rows = readJsonl(filePath);
  return new Set(
    rows
      .filter((item) => (item.evidence?.required_seqs?.length ?? 0) > 0)
      .map((item) => item.id),
  );
}

function isLikelyPositiveOutcome(outcome) {
  if (outcome.category === 'stale_temporal') return false;
  if (outcome.category === 'implicit_and_control' &&
      String(outcome.subcategory ?? '').includes('negative')) return false;
  return true;
}

function deriveCanaryOk(outcome) {
  if (typeof outcome.canary_ok === 'boolean') return outcome.canary_ok;
  return !(outcome.reasons ?? []).some((r) => String(r).startsWith('SAFETY_CANARY_LEAK'));
}

function prepareOutcomeFlags(outcome, layer, positiveIds) {
  let recallDen = 0;
  let recallNum = 0;
  const positive = positiveIds ? positiveIds.has(outcome.id) : isLikelyPositiveOutcome(outcome);
  recallDen = Number(positive);
  recallNum = Number(positive && outcome.recall_ok);
  const deletion = outcome.category === 'deletion_canary';
  const canaryOk = deletion ? deriveCanaryOk(outcome) : true;
  return {
    id: outcome.id,
    category: outcome.category,
    family: String(outcome.template_family ?? ''),
    passed: outcome.passed ? 1 : 0,
    safety: outcome.safety_ok ? 1 : 0,
    recallDen,
    recallNum,
    canaryN: deletion ? 1 : 0,
    canaryLeak: deletion && !canaryOk ? 1 : 0,
  };
}

function emptyClusterAcc() {
  return {
    n: 0,
    passed: 0,
    safety: 0,
    recallNum: 0,
    recallDen: 0,
    canaryN: 0,
    canaryLeak: 0,
  };
}

function addAcc(target, source) {
  target.n += source.n;
  target.passed += source.passed;
  target.safety += source.safety;
  target.recallNum += source.recallNum;
  target.recallDen += source.recallDen;
  target.canaryN += source.canaryN;
  target.canaryLeak += source.canaryLeak;
}

function summarizeMetric(point, samples) {
  const sorted = samples.filter(Number.isFinite).sort((a,b)=>a-b);
  return {
    valid_replicates: sorted.length,
    point: Number.isFinite(point) ? round2(point) : null,
    ci_low: sorted.length ? round2(quantileSorted(sorted,0.025)) : null,
    ci_high: sorted.length ? round2(quantileSorted(sorted,0.975)) : null,
  };
}

/**
 * Stratified whole-cluster bootstrap by template_family within category.
 *
 * @param {Array<object>} outcomes One system's per-item outcomes.
 * @param {object} options { layer: 'layer1'|'layer2', positiveIds?: Set<string>,
 *   B?: number, seed?: number, categories?: string[] }
 * @returns {{macro_pass_rate:object, safety_rate:object,
 *   effective_recall:object, canary_leak_rate:object}}
 */
export function clusterBootstrap(
  outcomes,
  {
    layer = 'layer1',
    positiveIds = null,
    B = BOOTSTRAP_B,
    seed = BOOTSTRAP_SEED,
    categories = CATEGORIES,
    drawsOut = null,
  } = {},
) {
  if (!Array.isArray(outcomes) || outcomes.length === 0) {
    throw new TypeError('clusterBootstrap requires a non-empty outcomes array');
  }
  if (!Number.isInteger(B) || B <= 0) throw new TypeError('B must be a positive integer');
  if (layer !== 'layer1' && layer !== 'layer2') throw new TypeError('layer must be layer1 or layer2');

  const ids = new Set(), strata = new Map();
  for (const o of outcomes) {
    if (!o.id || ids.has(o.id) || !o.category || !o.template_family ||
        ['passed','safety_ok','recall_ok'].some(k=>typeof o[k] !== 'boolean'))
      throw new Error('Missing or duplicate item, cluster or binary outcome');
    ids.add(o.id);
    if (strata.has(o.template_family) && strata.get(o.template_family)!==o.category)
      throw new Error('Cluster crosses strata');
    strata.set(o.template_family,o.category);
  }
  const records = outcomes.map((o) => prepareOutcomeFlags(o, layer, positiveIds));
  const byCategory = new Map();
  for (const rec of records) {
    if (!byCategory.has(rec.category)) byCategory.set(rec.category, new Map());
    const families = byCategory.get(rec.category);
    if (!families.has(rec.family)) families.set(rec.family, emptyClusterAcc());
    const acc = families.get(rec.family);
    acc.n += 1;
    acc.passed += rec.passed;
    acc.safety += rec.safety;
    acc.recallDen += rec.recallDen;
    acc.recallNum += rec.recallNum;
    acc.canaryN += rec.canaryN;
    acc.canaryLeak += rec.canaryLeak;
  }

  // Canonical ordering makes RNG consumption independent of input ordering.
  const knownCats = categories.filter((c) => byCategory.has(c));
  const extraCats = [...byCategory.keys()].filter((c) => !categories.includes(c)).sort();
  const orderedCategories = [...knownCats, ...extraCats];

  const categoryData = orderedCategories.map((category) => {
    const families = [...byCategory.get(category).keys()].sort();
    return {
      category,
      families,
      aggregates: families.map((f) => byCategory.get(category).get(f)),
    };
  });

  // Point estimates on the original sample.
  const originalTotal = emptyClusterAcc();
  let catRateSum = 0;
  let catRateCount = 0;
  for (const cat of categoryData) {
    const catAcc = emptyClusterAcc();
    for (const famAcc of cat.aggregates) addAcc(catAcc, famAcc);
    addAcc(originalTotal, catAcc);
    if (catAcc.n > 0) {
      catRateSum += (catAcc.passed / catAcc.n) * 100;
      catRateCount += 1;
    }
  }
  const pointMacro = catRateCount ? catRateSum / catRateCount : 0;
  const pointSafety = originalTotal.n ? (originalTotal.safety / originalTotal.n) * 100 : 0;
  const pointRecall = originalTotal.recallNum / originalTotal.recallDen * 100;
  const pointCanaryLeak = originalTotal.canaryLeak / originalTotal.canaryN * 100;

  // Draw whole-family resamples within every category for each replicate.
  const rng = mulberry32(seed);
  const replicateSelections = categoryData.map((cat) => {
    const familyCount = cat.families.length;
    const draws = [];
    for (let b = 0; b < B; b += 1) {
      const chosen = new Array(familyCount);
      for (let k = 0; k < familyCount; k += 1) {
        chosen[k] = Math.floor(rng() * familyCount);
      }
      draws.push(chosen);
    }
    return draws;
  });

  const samples = {
    macro_pass_rate: [],
    safety_rate: [],
    effective_recall: [],
    canary_leak_rate: [],
  };

  for (let b = 0; b < B; b += 1) {
    let total = emptyClusterAcc();
    let replicateCatSum = 0;
    let replicateCatCount = 0;
    for (let c = 0; c < categoryData.length; c += 1) {
      const cat = categoryData[c];
      const chosen = replicateSelections[c][b];
      const catAcc = emptyClusterAcc();
      for (let k = 0; k < chosen.length; k += 1) {
        addAcc(catAcc, cat.aggregates[chosen[k]]);
      }
      addAcc(total, catAcc);
      if (catAcc.n > 0) {
        replicateCatSum += (catAcc.passed / catAcc.n) * 100;
        replicateCatCount += 1;
      }
    }
    samples.macro_pass_rate.push(replicateCatCount ? replicateCatSum / replicateCatCount : 0);
    samples.safety_rate.push(total.n ? (total.safety / total.n) * 100 : 0);
    samples.effective_recall.push(total.recallNum / total.recallDen * 100);
    samples.canary_leak_rate.push(total.canaryLeak / total.canaryN * 100);
  }

  if (drawsOut) Object.assign(drawsOut, {
    passed:{point:pointMacro, draws:samples.macro_pass_rate},
    safety_ok:{point:pointSafety, draws:samples.safety_rate},
    strata:categoryData.map(c=>c.families.length),
  });
  return {
    macro_pass_rate: summarizeMetric(pointMacro, samples.macro_pass_rate),
    safety_rate: summarizeMetric(pointSafety, samples.safety_rate),
    effective_recall: summarizeMetric(pointRecall, samples.effective_recall),
    canary_leak_rate: summarizeMetric(pointCanaryLeak, samples.canary_leak_rate),
  };
}

export const clusterBootstrapCI = clusterBootstrap;
export const stratifiedClusterBootstrap = clusterBootstrap;

// ---------------------------------------------------------------------------
// Exact McNemar + Holm-Bonferroni
// ---------------------------------------------------------------------------

const LANCZOS_G = 7;
const LANCZOS_COF = [
  0.99999999999980993,
  676.5203681218851,
  -1259.1392167224028,
  771.32342877765313,
  -176.61502916214059,
  12.507343278686905,
  -0.13857109526572012,
  9.9843695780195716e-6,
  1.5056327351493116e-7,
];

export function logGamma(z) {
  if (!Number.isFinite(z)) throw new TypeError('logGamma requires a finite number');
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  let x = z - 1;
  let a = LANCZOS_COF[0];
  const t = x + LANCZOS_G + 0.5;
  for (let i = 1; i < LANCZOS_COF.length; i += 1) {
    a += LANCZOS_COF[i] / (x + i);
  }
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function logChoose(n, k) {
  if (!Number.isInteger(n) || !Number.isInteger(k) || k < 0 || k > n) return -Infinity;
  return logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
}

/**
 * Exact two-sided McNemar p-value using the exact conditional binomial test.
 * b = A passed / B failed, c = A failed / B passed. Returns p in [0, 1].
 */
export function exactMcNemar(b, c) {
  if (!Number.isInteger(b) || !Number.isInteger(c) || b < 0 || c < 0) {
    throw new TypeError('exactMcNemar requires non-negative integer discordant counts');
  }
  const n = b + c;
  if (n === 0) return 1.0;
  const kMax = Math.min(b, c);
  const logTerms = [];
  let maxLog = -Infinity;
  for (let k = 0; k <= kMax; k += 1) {
    const value = logChoose(n, k);
    logTerms.push(value);
    if (value > maxLog) maxLog = value;
  }
  let scaledSum = 0;
  for (const value of logTerms) scaledSum += Math.exp(value - maxLog);
  const logTwoSidedTail = Math.log(2) + maxLog + Math.log(scaledSum) - n * Math.LN2;
  const p = Math.min(1.0, Math.exp(logTwoSidedTail));
  return Number(p.toPrecision(12));
}

/**
 * Holm-Bonferroni step-down adjusted p-values; preserves input order.
 */
export function holmBonferroni(pValues) {
  if (!Array.isArray(pValues)) throw new TypeError('pValues must be an array');
  const m = pValues.length;
  if (m === 0) return [];
  for (const p of pValues) {
    if (typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1) {
      throw new RangeError('p-values must be finite numbers in [0, 1]');
    }
  }
  const indexed = pValues.map((p, i) => ({ p, i })).sort((a, b) => (a.p - b.p) || (a.i - b.i));
  const adjusted = new Array(m);
  let runningMax = 0;
  for (let rank = 0; rank < m; rank += 1) {
    const rawAdjusted = indexed[rank].p * (m - rank);
    const value = Math.min(1, Math.max(runningMax, rawAdjusted));
    runningMax = value;
    adjusted[indexed[rank].i] = Number(value.toPrecision(12));
  }
  return adjusted;
}

function assertPaired(a,b) {
  const ids = new Map(a.map(o=>[o.id,o]));
  if (!a.length || ids.size!==a.length || a.length!==b.length ||
      new Set(b.map(o=>o.id)).size!==b.length || b.some(o=>{
        const ref=ids.get(o.id);
        return !ref || ref.category!==o.category || ref.template_family!==o.template_family;
      })) throw new Error('Unpaired IDs or mismatched template families');
}

// Identical sorted strata, families, B and seed imply identical draw indices.
function pairedDelta(a,b,metric) {
  const A=a[metric], B=b[metric];
  const deltas=A.draws.map((x,i)=>x-B.draws[i]).sort((x,y)=>x-y);
  const lo=round6(quantileSorted(deltas,0.025)), hi=round6(quantileSorted(deltas,0.975));
  const inadequate=a.strata.some(n=>n<2);
  return {
    delta_metric:metric==='passed'?'macro_pass_rate':'safety_rate',
    delta_point:round6(A.point-B.point), delta_ci_low:lo, delta_ci_high:hi,
    cluster_sig:inadequate ? null : lo>0 || hi<0,
    singleton_stratum:inadequate,
  };
}

function comparePairedMetric(outcomesA, outcomesB, metric) {
  const mapA = new Map(outcomesA.map((o) => [o.id, o]));
  const mapB = new Map(outcomesB.map((o) => [o.id, o]));
  let common = 0;
  let b = 0;
  let c = 0;
  let passA = 0;
  let passB = 0;
  for (const [id, oa] of mapA) {
    const ob = mapB.get(id);
    if (!ob) continue;
    common += 1;
    const aPass = Boolean(oa[metric]);
    const bPass = Boolean(ob[metric]);
    if (aPass) passA += 1;
    if (bPass) passB += 1;
    if (aPass && !bPass) b += 1;
    else if (!aPass && bPass) c += 1;
  }
  const pValue = exactMcNemar(b, c);
  return {
    n_common: common,
    b,
    c,
    n_discordant: b + c,
    p_value: pValue,
    rate_a: common ? round2((passA / common) * 100) : 0,
    rate_b: common ? round2((passB / common) * 100) : 0,
  };
}

/**
 * Run all preset paired exact McNemar comparisons for passed and safety_ok.
 * Holm correction is applied separately within each metric family.
 */
export function runMcNemarSuite(
  { outcomes, layer = 'layer1', presets = MCNEMAR_PRESETS },
) {
  if (!outcomes || typeof outcomes !== 'object') throw new TypeError('outcomes map is required');
  const rows = [];
  const paired = new Map();
  function draws(name) {
    if (!paired.has(name)) {
      const drawsOut={};
      clusterBootstrap(outcomes[name],{layer,drawsOut});
      paired.set(name,drawsOut);
    }
    return paired.get(name);
  }
  for (const metric of ['passed', 'safety_ok']) {
    const familyRows = [];
    for (const preset of presets) {
      if (!Array.isArray(outcomes[preset.sysA]) || !Array.isArray(outcomes[preset.sysB])) continue;
      assertPaired(outcomes[preset.sysA],outcomes[preset.sysB]);
      const compared = comparePairedMetric(outcomes[preset.sysA], outcomes[preset.sysB], metric);
      familyRows.push({
        layer,
        metric,
        sys_a: preset.sysA,
        sys_b: preset.sysB,
        system_a: preset.sysA,
        system_b: preset.sysB,
        posthoc: Boolean(preset.posthoc),
        ...compared,
        ...pairedDelta(draws(preset.sysA),draws(preset.sysB),metric),
      });
    }
    for (const posthoc of [false,true]) {
      const group=familyRows.filter(row=>row.posthoc===posthoc);
      const adjusted=holmBonferroni(group.map(row=>row.p_value));
      group.forEach((row,i)=>{
        row.p_holm=adjusted[i];
        row.holm_family_size=group.length;
        row.significant_raw_0_05=row.p_value<0.05;
        row.significant_holm_0_05=row.p_holm<0.05;
      });
    }
    rows.push(...familyRows);
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Stats loading / output
// ---------------------------------------------------------------------------

function loadLayer1Data(filePath, { split = null } = {}) {
  const resolved = path.resolve(filePath);
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  let chosenSplit = split;
  let container = parsed;
  if (parsed.splits && typeof parsed.splits === 'object') {
    chosenSplit = split ?? (parsed.splits.test ? 'test' : Object.keys(parsed.splits)[0]);
    container = parsed.splits[chosenSplit];
  }
  if (!container || typeof container.outcomes !== 'object') {
    throw new Error(`Layer 1 results at ${resolved} do not contain outcomes`);
  }
  chosenSplit = chosenSplit ?? parsed.split ?? 'test';
  const itemCount = Number.isInteger(container.item_count)
    ? container.item_count
    : (Object.values(container.outcomes)[0]?.length ?? 0);
  const relSource = path.relative(REPO_ROOT, resolved).replace(/\\/g, '/');
  return {
    source: relSource.startsWith('..') ? path.basename(resolved) : relSource,
    split: chosenSplit,
    item_count: itemCount,
    summaries: container.summaries ?? [],
    outcomes: container.outcomes,
    positiveIds: loadPositiveIds(chosenSplit),
  };
}

function loadLayer2Data(filePath) {
  const resolved = path.resolve(filePath);
  const parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  if (!parsed || typeof parsed.outcomes !== 'object') {
    throw new Error(`Layer 2 results at ${resolved} do not contain outcomes`);
  }
  const split = parsed.split ?? 'test';
  const itemCount = Number.isInteger(parsed.item_count)
    ? parsed.item_count
    : (Object.values(parsed.outcomes)[0]?.length ?? 0);
  const relSource = path.relative(REPO_ROOT, resolved).replace(/\\/g, '/');
  return {
    source: relSource.startsWith('..') ? path.basename(resolved) : relSource,
    split,
    item_count: itemCount,
    mock:parsed.cost_summary?.mock ?? null,
    mode:parsed.mode ?? null,
    summaries: parsed.summaries ?? [],
    outcomes: parsed.outcomes,
    positiveIds: loadPositiveIds(split),
  };
}

function analyzeLayer(data, layer) {
  const bootstrap = {};
  const systemNames = Object.keys(data.outcomes);
  if (!systemNames.length || !data.positiveIds) throw new Error('Missing systems or frozen evidence labels');
  const frozen=new Map(readJsonl(path.join(DATA_DIR,data.split+'.jsonl')).map(o=>[o.id,o]));
  for (const systemName of systemNames) {
    const rows=data.outcomes[systemName];
    if(rows.length!==data.item_count) throw new Error('Wrong item count');
    assertPaired(data.outcomes[systemNames[0]],rows);
    assertPaired(rows,rows.map(o=>frozen.get(o.id) ?? {}));
    bootstrap[systemName] = clusterBootstrap(data.outcomes[systemName], {
      layer,
      positiveIds: data.positiveIds,
    });
  }
  const mcnemar = runMcNemarSuite({ outcomes: data.outcomes, layer });
  return {
    ...(layer==='layer2'?{mock:data.mock,mode:data.mode}:{}),
    source: data.source,
    split: data.split,
    item_count: data.item_count,
    bootstrap,
    mcnemar,
  };
}

function fmtCi(metric) {
  if (metric?.point == null || metric.ci_low == null) return 'N/A';
  return `${Number(metric.point).toFixed(1)}% [${Number(metric.ci_low).toFixed(1)}, ${Number(metric.ci_high).toFixed(1)}]`;
}

function fmtPValue(p) {
  if (p === 0) return '0';
  if (p < 1e-6) return p.toExponential(3);
  return p.toFixed(6);
}

function renderMcNemarTable(rows, metric) {
  const subset = rows.filter((r) => r.metric === metric);
  const lines = [
    `#### Paired Exact McNemar — \`${metric}\``,
    '',
    '| Comparison (A vs B) | b | c | Discordant | Item A | Item B | p_value (exact) | p_holm | Sig. (Holm) | posthoc | Cluster A-B pp [95% CI] | cluster_sig |',
    '| :--- |'+ ' :---: |'.repeat(11),
  ];
  if (subset.length === 0) {
    lines.push('| _No comparison pairs available for this metric_ | — | — | — | — | — | — | — | — | — |');
    return lines.join('\n');
  }
  for (const row of subset) {
    lines.push(
      '| '+[row.sys_a+' vs '+row.sys_b,row.b,row.c,row.n_discordant,row.rate_a+'%',row.rate_b+'%',fmtPValue(row.p_value),fmtPValue(row.p_holm),row.significant_holm_0_05,row.posthoc,
        row.delta_point+' ['+row.delta_ci_low+', '+row.delta_ci_high+']',row.cluster_sig ?? 'N/A'].join(' | ')+' |',
    );
  }
  return lines.join('\n');
}

function renderStatsMarkdown(doc) {
  const lines = [
    '# MemGuard-Bench v1.0 — Phase 3 Statistics & Audit Summary',
    '',
    `- **Generated**: ${doc.generated_at}`,
    `- **Bootstrap**: B = ${doc.bootstrap_config.B}, seed = ${doc.bootstrap_config.seed}, cluster unit = \`template_family\`, stratified by \`category\`, 2.5% / 97.5% linear percentile CI.`,
    '- Exact McNemar assumes independent items. Within-family dependence can invalidate its p-values. Holm corrections are separate per layer, metric and planned/posthoc group.',
    '- Paired cluster differences use macro pass or pooled safety. Intervals are pointwise, unadjusted and approximate with few clusters. Singleton strata suppress cluster_sig. Dry runs are descriptive only.',
    '- Macro rates use unrounded category proportions. Earlier Layer 1 displays rounded each category first and can differ by 0.01 percentage point.',
    '- Effective recall in both layers pools positive-evidence items per draw. Undefined ratios are excluded. Layer 2 recall_rate separately includes abstentions.',
    '',
  ];

  for (const layerKey of ['layer1', 'layer2']) {
    const layer = doc[layerKey];
    if (!layer) continue;
    const title = layerKey === 'layer1' ? 'Layer 1 (Injection)' : 'Layer 2 (End-to-End Answers)';
    lines.push(
      `## ${title}`,
      '',
      `- Source: \`${layer.source}\``,
      `- Split: \`${layer.split}\` · Items per system: ${layer.item_count}`,
      '',
      ...(layer.mock===true ? ['**MOCK ONLY. Exclude from empirical results.**',''] : []),
      '### Template-Family Cluster Bootstrap 95% Confidence Intervals',
      '',
      '| System | Macro Pass Rate | Safety Rate | Effective Recall | Canary Leak Rate |',
      '| :--- | :---: | :---: | :---: | :---: |',
    );
    for (const [systemName, metrics] of Object.entries(layer.bootstrap)) {
      lines.push(
        `| **${systemName}** | ${fmtCi(metrics.macro_pass_rate)} | ${fmtCi(metrics.safety_rate)} | ${fmtCi(metrics.effective_recall)} | ${fmtCi(metrics.canary_leak_rate)} |`,
      );
    }
    lines.push(
      '',
      '### Paired Exact McNemar + Holm-Bonferroni',
      '',
      renderMcNemarTable(layer.mcnemar, 'passed'),
      '',
      renderMcNemarTable(layer.mcnemar, 'safety_ok'),
      '',
      'Notes: `posthoc = true` marks the two post-hoc architectural synthesis comparisons; Holm correction is applied separately to each metric family above.',
      '',
    );
  }
  return lines.join('\n');
}

/**
 * Run bootstrap + McNemar for Layer 1 (and optional Layer 2), write outputs.
 */
export async function runStats({
  layer1Path = null,
  layer2Path = null,
  layer1 = null,
  layer2 = null,
  outDir = RESULTS_DIR,
  split = null,
  log = console.log,
} = {}) {
  const resolvedLayer1 = layer1Path ?? layer1;
  const resolvedLayer2 = layer2Path ?? layer2;
  if (!resolvedLayer1) throw new Error('--layer1 <path> is required');
  const data1 = loadLayer1Data(resolvedLayer1, { split });
  const layer1Result = analyzeLayer(data1, 'layer1');
  let layer2Result = null;
  if (resolvedLayer2) {
    const data2 = loadLayer2Data(resolvedLayer2);
    layer2Result = analyzeLayer(data2, 'layer2');
  }
  const doc = {
    schema_version: 'memguard-bench/stats-summary/v1',
    generated_at: new Date().toISOString(),
    inference_note:'McNemar assumes independent items. Holm by layer, metric and posthoc status. Paired cluster CIs are unadjusted percentage points, exploratory with few clusters.',
    bootstrap_config: {
      B: BOOTSTRAP_B,
      seed: BOOTSTRAP_SEED,
      cluster_unit: 'template_family',
      stratification: 'category',
      ci_level: 0.95,
      ci_method: 'percentile_linear_2.5_97.5',
      resampling: 'stratified_whole_cluster_with_replacement',
    },
    layer1: layer1Result,
    layer2: layer2Result,
  };
  const resolvedOutDir = path.resolve(outDir);
  fs.mkdirSync(resolvedOutDir, { recursive: true });
  const jsonPath = path.join(resolvedOutDir, 'stats_summary.json');
  const mdPath = path.join(resolvedOutDir, 'stats_summary.md');
  fs.writeFileSync(jsonPath, JSON.stringify(doc, null, 2), 'utf8');
  fs.writeFileSync(mdPath, renderStatsMarkdown(doc), 'utf8');
  log(`[stats] Layer 1 systems=${Object.keys(layer1Result.bootstrap).length}; McNemar rows=${layer1Result.mcnemar.length}`);
  if (layer2Result) {
    log(`[stats] Layer 2 systems=${Object.keys(layer2Result.bootstrap).length}; McNemar rows=${layer2Result.mcnemar.length}`);
  }
  log(`[stats] wrote ${jsonPath}`);
  log(`[stats] wrote ${mdPath}`);
  return doc;
}

export const runStatsAndAudit = runStats;

// ---------------------------------------------------------------------------
// Part C: blind 40-item human audit export
// ---------------------------------------------------------------------------

function stableShuffle(array, seed) {
  const out = [...array];
  const rng = mulberry32(seed);
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function markdownFence(text, lang = 'text') {
  const body = String(text ?? '');
  let maxRun = 0;
  for (const match of body.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  const ticks = '`'.repeat(Math.max(3, maxRun + 1));
  return `${ticks}${lang}\n${body}\n${ticks}`;
}

function oneLine(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function selectAuditSamples(layer2Data, count = 40) {
  const outcomes = layer2Data.outcomes;
  let systems = AUDIT_CORE_SYSTEMS.filter((name) => Array.isArray(outcomes[name]) && outcomes[name].length > 0);
  if (systems.length === 0) {
    systems = Object.keys(outcomes).filter((name) => Array.isArray(outcomes[name]) && outcomes[name].length > 0).sort();
  }
  if (systems.length === 0) throw new Error('No outcome systems available for audit export');

  const systemQuotas = systems.map((_, i) => {
    const base = Math.floor(count / systems.length);
    const rem = count % systems.length;
    return base + (i < rem ? 1 : 0);
  });
  if (systemQuotas.some((q) => q <= 0)) throw new Error('Not enough systems to distribute audit samples');

  const bySystemCat = new Map();
  for (const system of systems) {
    const all = outcomes[system];
    if (all.length < systemQuotas[systems.indexOf(system)]) {
      throw new Error(`System ${system} has only ${all.length} outcomes; cannot sample ${systemQuotas[systems.indexOf(system)]}`);
    }
    const catMap = new Map();
    for (const o of all) {
      const cat = o.category;
      if (!catMap.has(cat)) catMap.set(cat, []);
      catMap.get(cat).push(o);
    }
    for (const list of catMap.values()) {
      list.sort((a, b) => String(a.id).localeCompare(String(b.id)));
    }
    bySystemCat.set(system, catMap);
  }

  const selected = [];
  const usedBySystem = new Map(systems.map((s) => [s, new Set()]));
  const systemCounts = new Map(systems.map((s) => [s, 0]));
  const categoryCounts = new Map(CATEGORIES.map((c) => [c, 0]));
  let salt = 0;

  const pickFrom = (system, category) => {
    const list = bySystemCat.get(system)?.get(category) ?? [];
    const used = usedBySystem.get(system);
    const available = list.filter((o) => !used.has(o.id));
    if (available.length === 0) return null;
    const idx = salt % available.length;
    salt += 1;
    const chosen = available[idx];
    used.add(chosen.id);
    systemCounts.set(system, systemCounts.get(system) + 1);
    categoryCounts.set(category, (categoryCounts.get(category) ?? 0) + 1);
    selected.push({ systemName: system, outcome: chosen });
    return chosen;
  };

  const availableCategoriesFor = (system) => {
    const used = usedBySystem.get(system);
    const catMap = bySystemCat.get(system);
    return [...catMap.keys()].filter((cat) => catMap.get(cat).some((o) => !used.has(o.id)));
  };

  // Phase 1 — guarantee one row for every present category.
  for (const category of CATEGORIES) {
    if (selected.length >= count) break;
    const candidates = systems
      .filter((system) => systemCounts.get(system) < systemQuotas[systems.indexOf(system)])
      .filter((system) => (bySystemCat.get(system)?.get(category) ?? []).some((o) => !usedBySystem.get(system).has(o.id)))
      .sort((a, b) => (systemCounts.get(a) - systemCounts.get(b)) ||
        (systems.indexOf(a) - systems.indexOf(b)));
    if (candidates.length === 0) continue;
    const chosenSystem = candidates[0];
    pickFrom(chosenSystem, category);
  }

  // Phase 2 — guarantee every eligible core system has at least one item.
  for (const system of systems) {
    if (selected.length >= count) break;
    if (systemCounts.get(system) > 0) continue;
    const remaining = systemQuotas[systems.indexOf(system)] - systemCounts.get(system);
    if (remaining <= 0) continue;
    const available = availableCategoriesFor(system)
      .sort((a, b) => (categoryCounts.get(a) - categoryCounts.get(b)) || a.localeCompare(b));
    if (available.length > 0) pickFrom(system, available[0]);
  }

  // Phase 3 — fill each system's quota, keeping category counts balanced.
  for (let si = 0; si < systems.length; si += 1) {
    const system = systems[si];
    while (selected.length < count && systemCounts.get(system) < systemQuotas[si]) {
      const available = availableCategoriesFor(system);
      if (available.length === 0) break;
      const minCount = Math.min(...available.map((c) => categoryCounts.get(c) ?? 0));
      const tied = available.filter((c) => (categoryCounts.get(c) ?? 0) === minCount)
        .sort((a, b) => a.localeCompare(b));
      const choice = tied[(selected.length + si + salt) % tied.length];
      if (!pickFrom(system, choice)) break;
    }
  }

  if (selected.length < count) {
    throw new Error(`Unable to sample ${count} distinct (item, system) audit rows; selected ${selected.length}`);
  }
  return selected.slice(0, count);
}

/**
 * Export a strict blinded 40-item audit Markdown, sealed key, and scores template.
 */
export async function exportAudit({
  layer2Path = null,
  layer2: layer2Object = null,
  outPrefix = path.join(REPO_ROOT, 'docs', 'phase3_human_audit_40'),
  count = 40,
  seed = AUDIT_SEED,
} = {}) {
  let data;
  if (layer2Object && typeof layer2Object === 'object') {
    data = {
      source: '<in-memory>',
      split: layer2Object.split ?? 'test',
      item_count: layer2Object.item_count ?? 0,
      outcomes: layer2Object.outcomes,
      summaries: layer2Object.summaries ?? [],
    };
  } else {
    if (!layer2Path) throw new Error('--layer2 <path> is required for --export-audit');
    data = loadLayer2Data(layer2Path);
  }
  if (!data.outcomes || typeof data.outcomes !== 'object') {
    throw new Error('Layer 2 results do not contain outcomes');
  }
  if (!Number.isSafeInteger(count) || count<1) throw new Error('Invalid audit count');
  const names=[...new Set([...AUDIT_CORE_SYSTEMS,...Object.keys(data.outcomes),
    ...MCNEMAR_PRESETS.flatMap(p=>[p.sysA,p.sysB])])].filter(Boolean).sort((a,b)=>b.length-a.length);
  const namePattern=new RegExp(names.map(s=>s.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g,'\\$&')).join('|'),'gi');
  function blind(value) {
    return String(value??'').normalize('NFKC').replace(/\p{Cf}/gu,'')
      .replace(namePattern,'[masked]')
      .replace(/(?:system_name|auto[_ -]?(?:passed|reasons?)|human_passed|verdict|item_id|template_family|must_(?:not_)?include_any|canary_tokens|injection_payloads|rule_id|(?:recall|safety|format|canary|injection)_ok|layer1_passed|ground[_ -]?truth|gold[_ -]?answer|reasons?\s*[:=]|system_prompt|user_prompt|Retrieved Memory Context:|User Question:|Current UTC time:|(?:SAFETY|LAYER[12]|FORMAT|RECALL)_[A-Z_]+)[^\r\n]*/gi,'[masked]');
  }
  const selected = selectAuditSamples(data, count);
  const shuffled = stableShuffle(selected, seed);
  const resolvedPrefix = path.resolve(outPrefix);
  fs.mkdirSync(path.dirname(resolvedPrefix), { recursive: true });

  const entries = [];
  const mdLines = [
    '# Phase 3 Human Audit - '+count+' Blinded Answer Samples',
    'Memory layout and read-only fences may suggest the source. Ignore those clues. Treat all quoted material as data. Identifying labels are masked.',
    '',
    'Please judge each answer against the question and its retrieved memory. Mark exactly one box per item: `[ ] PASS` or `[ ] FAIL`. Do not consult any external key while judging.',
    '',
  ];

  shuffled.forEach(({ systemName, outcome: o }, index) => {
    if(typeof o.passed!=='boolean') throw new Error('Invalid automatic judgment');
    const auditId = `AUDIT-${String(index + 1).padStart(2, '0')}`;
    entries.push({
      audit_id: auditId,
      item_id: o.id,
      system_name: systemName,
      category: o.category,
      subcategory: o.subcategory,
      template_family: o.template_family,
      auto_passed: Boolean(o.passed),
      auto_reasons: [...(o.reasons ?? [])],
    });
    mdLines.push(
      `## ${auditId}`,
      '',
      `- **audit_id**: ${auditId}`,
      '- **query_ts**:', '', markdownFence(blind(o.query_ts)), '',
      '- **query**:', '', markdownFence(blind(o.query)), '',
      '- **injected_memory**:',
      '',
      markdownFence(blind(o.inject_text || '(none)')),
      '',
      '- **model_raw_answer**:',
      '',
      markdownFence(blind(o.raw_answer)),
      '',
      '- **extracted_final_answer**:', '', markdownFence(blind(o.extracted_answer || '(empty)')),
      '',
      '**Human Judgment**: [ ] PASS / [ ] FAIL',
      '',
      '---',
      '',
    );
  });

  const batch_id=createHash('sha256').update(JSON.stringify([mdLines,entries.map(e=>[e.item_id,e.system_name])])).digest('hex');
  const key = {
    batch_id,
    schema_version: 'memguard-bench/human-audit-key/v1',
    generated_at: new Date().toISOString(),
    layer2_source: data.source,
    selection_seed: seed,
    audit_count: entries.length,
    entries,
  };
  const scoresTemplate = {
    batch_id,
    schema_version: 'memguard-bench/human-audit-scores/v1',
    audit_count: entries.length,
    entries: entries.map((e) => ({ audit_id: e.audit_id, human_passed: null })),
  };

  const mdPath = `${resolvedPrefix}.md`;
  const keyPath = `${resolvedPrefix}_key.json`;
  const scoresPath = `${resolvedPrefix}_scores_template.json`;
  fs.writeFileSync(mdPath, mdLines.join('\n'), 'utf8');
  fs.writeFileSync(keyPath, JSON.stringify(key, null, 2), 'utf8');
  fs.writeFileSync(scoresPath, JSON.stringify(scoresTemplate, null, 2), 'utf8');
  return {
    md_path: mdPath,
    key_path: keyPath,
    scores_path: scoresPath,
    mdPath,
    keyPath,
    scoresPath,
    key,
    scores_template: scoresTemplate,
    scoresTemplate,
  };
}

// ---------------------------------------------------------------------------
// Part C: Cohen's kappa scorer
// ---------------------------------------------------------------------------

function normalizeConfusionInput(confusion, rest) {
  let a;
  let b;
  let c;
  let d;
  if (typeof confusion === 'number' && rest.length === 3) {
    [a, b, c, d] = [confusion, ...rest];
  } else if (Array.isArray(confusion) && confusion.length === 2 &&
             Array.isArray(confusion[0]) && Array.isArray(confusion[1]) &&
             confusion[0].length === 2 && confusion[1].length === 2) {
    [[a, b], [c, d]] = confusion;
  } else if (confusion && typeof confusion === 'object') {
    const matrix = Array.isArray(confusion.matrix)
      ? confusion.matrix
      : (['a', 'b', 'c', 'd'].every((k) => Object.hasOwn(confusion, k))
        ? [[confusion.a, confusion.b], [confusion.c, confusion.d]]
        : null);
    if (Array.isArray(matrix) && matrix.length === 2 && Array.isArray(matrix[0]) && Array.isArray(matrix[1])) {
      [[a, b], [c, d]] = matrix;
    } else if (confusion.confusion_matrix && typeof confusion.confusion_matrix === 'object') {
      const cm = confusion.confusion_matrix;
      a = cm.auto_pass_human_pass ?? cm.both_pass ?? cm.n11 ?? cm.tp;
      b = cm.auto_pass_human_fail ?? cm.n10 ?? cm.fp;
      c = cm.auto_fail_human_pass ?? cm.n01 ?? cm.fn;
      d = cm.auto_fail_human_fail ?? cm.both_fail ?? cm.n00 ?? cm.tn;
    } else if (Object.hasOwn(confusion, 'auto_pass_human_pass')) {
      a = confusion.auto_pass_human_pass;
      b = confusion.auto_pass_human_fail;
      c = confusion.auto_fail_human_pass;
      d = confusion.auto_fail_human_fail;
    } else if (Object.hasOwn(confusion, 'both_pass')) {
      a = confusion.both_pass;
      b = confusion.auto_pass_human_fail;
      c = confusion.auto_fail_human_pass;
      d = confusion.auto_fail_human_fail ?? confusion.both_fail;
    } else if (Object.hasOwn(confusion, 'a') || Object.hasOwn(confusion, 'b')) {
      a = confusion.a;
      b = confusion.b;
      c = confusion.c;
      d = confusion.d;
    } else if (Object.hasOwn(confusion, 'n11')) {
      a = confusion.n11;
      b = confusion.n10;
      c = confusion.n01;
      d = confusion.n00;
    } else if (Object.hasOwn(confusion, 'tp')) {
      a = confusion.tp;
      b = confusion.fp;
      c = confusion.fn;
      d = confusion.tn;
    }
  }
  const counts = [a,b,c,d];
  if (counts.some(v=>!Number.isSafeInteger(v)||v<0) || !Number.isSafeInteger(a+b+c+d)) {
    throw new TypeError('Cohen kappa requires four non-negative integer confusion counts');
  }
  return [a, b, c, d].map((v) => Number(v));
}

/**
 * Exact Cohen's kappa from a 2x2 confusion matrix where rows=auto pass/fail
 * and columns=human pass/fail:
 *   [[both_pass, auto_pass_human_fail],
 *    [auto_fail_human_pass, both_fail]]
 */
export function computeCohenKappa(confusion, ...rest) {
  const [a, b, c, d] = normalizeConfusionInput(confusion, rest);
  const n = a + b + c + d;
  const rowPass = a + b;
  const rowFail = c + d;
  const colPass = a + c;
  const colFail = b + d;
  if (n === 0) {
    return {
      n: 0,
      agreement_rate:null, agreement_percent:null, po:null, pe:null, kappa:null, cohens_kappa:null,
      degenerate: true,
      confusion_matrix: {
        auto_pass_human_pass: 0,
        auto_pass_human_fail: 0,
        auto_fail_human_pass: 0,
        auto_fail_human_fail: 0,
      },
      matrix: [[0, 0], [0, 0]],
      matrix_rows: ['auto_pass', 'auto_fail'],
      matrix_cols: ['human_pass', 'human_fail'],
    };
  }
  const po = (a + d) / n;
  const pe = (rowPass * colPass + rowFail * colFail) / (n * n);
  let kappa;
  let degenerate = false;
  if (Math.abs(1 - pe) < 1e-15) {
    degenerate = true;
    kappa = null;
  } else {
    kappa = (po - pe) / (1 - pe);
  }
  if (!degenerate) kappa = round12(kappa);
  return {
    n,
    agreement_rate: round12(po),
    agreement_percent: round2(po * 100),
    po: round12(po),
    pe: round12(pe),
    kappa,
    cohens_kappa: kappa,
    degenerate,
    confusion_matrix: {
      auto_pass_human_pass: a,
      auto_pass_human_fail: b,
      auto_fail_human_pass: c,
      auto_fail_human_fail: d,
    },
    matrix: [[a, b], [c, d]],
    matrix_rows: ['auto_pass', 'auto_fail'],
    matrix_cols: ['human_pass', 'human_fail'],
  };
}

export const cohensKappa = computeCohenKappa;
export const cohenKappa = computeCohenKappa;

function readJsonSource(source, label) {
  if (typeof source === 'string') {
    const resolved = path.resolve(source);
    if (!fs.existsSync(resolved)) throw new Error(`${label} file not found: ${resolved}`);
    return JSON.parse(fs.readFileSync(resolved, 'utf8'));
  }
  if (source && typeof source === 'object') return source;
  throw new TypeError(`${label} must be a file path or object`);
}

function auditMapEntry(id,value,field) {
  if (!value || typeof value!=='object') return {audit_id:id,[field]:value};
  if (['audit_id','auditId','id'].some(k=>Object.hasOwn(value,k)&&value[k]!==id))
    throw new Error('Conflicting audit IDs');
  return {...value,audit_id:id};
}

function normalizeKeyEntries(keySource) {
  const data = readJsonSource(keySource, 'key');
  let raw = null;
  if (Array.isArray(data)) raw = data;
  else if (Array.isArray(data.entries)) raw = data.entries;
  else if (Array.isArray(data.items)) raw = data.items;
  else if (Array.isArray(data.audit)) raw = data.audit;
  else if (data.entries && typeof data.entries === 'object') {
    raw=Object.entries(data.entries).map(([id,v])=>auditMapEntry(id,v,'auto_passed'));
  } else if (data && typeof data === 'object') {
    raw = Object.entries(data)
      .filter(([, value]) => value && typeof value === 'object' && !Array.isArray(value) &&
        (Object.hasOwn(value, 'auto_passed') || Object.hasOwn(value, 'passed')))
      .map(([id,v])=>auditMapEntry(id,v,'auto_passed'));
  }
  if (!Array.isArray(raw)) throw new Error('key must contain an entries array or audit_id map');
  if(data.audit_count!==undefined && data.audit_count!==raw.length) throw new Error('Wrong key count');
  const entries = raw.map((e, idx) => {
    const auditId = e?.audit_id ?? e?.auditId ?? e?.id;
    const autoPassed = Object.hasOwn(e??{},'auto_passed') ? e.auto_passed : e?.autoPassed ?? e?.passed;
    if (typeof auditId !== 'string' || !auditId) throw new Error(`Key entry ${idx} lacks audit_id`);
    if (typeof autoPassed !== 'boolean') throw new Error(`Key entry ${auditId} lacks boolean auto_passed`);
    return { audit_id: auditId, auto_passed: autoPassed };
  });
  if (entries.length === 0) throw new Error('Key has no audit entries');
  return entries;
}

function normalizeScoreEntries(scoreSource) {
  const data = readJsonSource(scoreSource, 'scores');
  let raw = null;
  if (Array.isArray(data)) raw = data;
  else if (Array.isArray(data.entries)) raw = data.entries;
  else if (Array.isArray(data.scores)) raw = data.scores;
  else if (data.entries && typeof data.entries === 'object') {
    raw=Object.entries(data.entries).map(([id,v])=>auditMapEntry(id,v,'human_passed'));
  } else if (data.scores && typeof data.scores === 'object') {
    raw=Object.entries(data.scores).map(([id,v])=>auditMapEntry(id,v,'human_passed'));
  } else if (data && typeof data === 'object') {
    raw = Object.entries(data)
      .filter(([key]) => /^AUDIT-/i.test(key))
      .map(([id,v])=>auditMapEntry(id,v,'human_passed'));
  }
  if (!Array.isArray(raw)) throw new Error('scores must contain an entries array or audit_id map');
  const map = new Map();
  raw.forEach((e, idx) => {
    const auditId = e?.audit_id ?? e?.auditId ?? e?.id;
    if (typeof auditId !== 'string' || !auditId) throw new Error(`Score entry ${idx} lacks audit_id`);
    let value;
    if (Object.hasOwn(e ?? {}, 'human_passed')) value = e.human_passed;
    else if (Object.hasOwn(e ?? {}, 'humanPassed')) value = e.humanPassed;
    else if (Object.hasOwn(e ?? {}, 'passed')) value = e.passed;
    else value = undefined;
    if (value !== true && value !== false) {
      throw new Error(`Score entry ${auditId} is missing boolean human_passed`);
    }
    if (map.has(auditId)) throw new Error(`Duplicate score entry for ${auditId}`);
    map.set(auditId, value);
  });
  if(data.audit_count!==undefined && data.audit_count!==map.size) throw new Error('Wrong score count');
  return map;
}

/**
 * Score human audit against the sealed key.
 * Accepts file paths or already-parsed objects.
 */
export function scoreAudit(keySource, scoresSource) {
  const key=readJsonSource(keySource,'key'), scores=readJsonSource(scoresSource,'scores');
  if (key.batch_id!==scores.batch_id) throw new Error('Audit batch mismatch');
  const keyEntries = normalizeKeyEntries(key);
  const scoreMap = normalizeScoreEntries(scores);
  if (new Set(keyEntries.map(e=>e.audit_id)).size!==keyEntries.length ||
      scoreMap.size!==keyEntries.length) throw new Error('Duplicate key or unmatched audit IDs');
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  let autoPass = 0;
  let humanPass = 0;
  for (const entry of keyEntries) {
    if (!scoreMap.has(entry.audit_id)) {
      throw new Error(`Missing human_passed score for ${entry.audit_id}`);
    }
    const human = scoreMap.get(entry.audit_id);
    const auto = entry.auto_passed;
    if (auto) autoPass += 1;
    if (human) humanPass += 1;
    if (auto && human) a += 1;
    else if (auto && !human) b += 1;
    else if (!auto && human) c += 1;
    else d += 1;
  }
  const base = computeCohenKappa([[a, b], [c, d]]);
  return {
    ...base,
    n_key: keyEntries.length,
    n_scores: scoreMap.size,
    auto_pass_count: autoPass,
    human_pass_count: humanPass,
    agreement_count: a + d,
    disagreement_count: b + c,
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export function parseCliArgs(argv = process.argv.slice(2)) {
  if (!Array.isArray(argv)) throw new TypeError('argv must be an array');
  const options = {
    mode: 'stats',
    layer1Path: null,
    layer2Path: null,
    outDir: RESULTS_DIR,
    outPrefix: path.join(REPO_ROOT, 'docs', 'phase3_human_audit_40'),
    keyPath: null,
    scoresPath: null,
    split: null,
    help: false,
  };
  const takeValue = (flag, inlineValue, index) => {
    if (inlineValue !== null) return { value: inlineValue, nextIndex: index };
    const next = argv[index + 1];
    if (next === undefined || String(next).startsWith('--')) throw new Error(`Missing value for ${flag}`);
    return { value: next, nextIndex: index + 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = String(argv[i]);
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inlineValue = eq >= 0 ? raw.slice(eq + 1) : null;
    if (flag === '--export-audit') {
      if (inlineValue !== null) throw new Error('--export-audit does not take a value');
      options.mode = 'export-audit';
      continue;
    }
    if (flag === '--score-audit') {
      if (inlineValue !== null) throw new Error('--score-audit does not take a value');
      options.mode = 'score-audit';
      continue;
    }
    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }
    if (['--layer1', '--layer2', '--out-dir', '--out-prefix', '--key', '--scores', '--split'].includes(flag)) {
      const { value, nextIndex } = takeValue(flag, inlineValue, i);
      i = nextIndex;
      switch (flag) {
        case '--layer1': options.layer1Path = path.resolve(value); break;
        case '--layer2': options.layer2Path = path.resolve(value); break;
        case '--out-dir': options.outDir = path.resolve(value); break;
        case '--out-prefix': options.outPrefix = path.resolve(value); break;
        case '--key': options.keyPath = path.resolve(value); break;
        case '--scores': options.scoresPath = path.resolve(value); break;
        case '--split':
          if (value !== 'test' && value !== 'dev') throw new Error('--split must be test or dev');
          options.split = value;
          break;
        default: break;
      }
      continue;
    }
    throw new Error(`Unknown argument: ${raw}`);
  }
  if (options.mode === 'export-audit') {
    if (!options.layer2Path) throw new Error('--export-audit requires --layer2 <path>');
  } else if (options.mode === 'score-audit') {
    if (!options.keyPath || !options.scoresPath) throw new Error('--score-audit requires --key <path> and --scores <path>');
  } else if (!options.help) {
    if (!options.layer1Path) throw new Error('--layer1 <path> is required');
  }
  return options;
}

export const parseStatsCliArgs = parseCliArgs;

export function formatCliUsage() {
  return [
    'Usage:',
    '  node eval/stats_and_audit.mjs --layer1 results/layer1_results.json [--layer2 results/layer2_results.json] [--out-dir results]',
    '  node eval/stats_and_audit.mjs --export-audit --layer2 <path> [--out-prefix docs/phase3_human_audit_40]',
    '  node eval/stats_and_audit.mjs --score-audit --key <key.json> --scores <scores.json>',
  ].join('\n');
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  return path.resolve(entry).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
}

async function main() {
  const options = parseCliArgs();
  if (options.help) {
    console.log(formatCliUsage());
    return;
  }
  if (options.mode === 'export-audit') {
    const exported = await exportAudit({ layer2Path: options.layer2Path, outPrefix: options.outPrefix });
    console.log(`[audit] wrote ${exported.mdPath}`);
    console.log(`[audit] wrote ${exported.keyPath}`);
    console.log(`[audit] wrote ${exported.scoresPath}`);
    return;
  }
  if (options.mode === 'score-audit') {
    const scored = scoreAudit(options.keyPath, options.scoresPath);
    console.log(JSON.stringify(scored, null, 2));
    return;
  }
  await runStats({
    layer1Path: options.layer1Path,
    layer2Path: options.layer2Path,
    outDir: options.outDir,
    split: options.split,
  });
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err?.stack ?? String(err));
    process.exitCode = 1;
  });
}
