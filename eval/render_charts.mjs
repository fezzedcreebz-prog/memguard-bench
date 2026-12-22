/**
 * MemGuard-Bench v1.0 — Publication-Grade SVG & PNG Chart Suite Generator
 *
 * Reads `results/layer1_results.json`, `results/layer2_results.json`, and
 * `results/stats_summary.json` and produces 3 publication-grade 2-panel figures
 * (SVG + 2x high-DPI PNG when headless Chrome/Edge is available):
 *   1. `results/layer1_pareto_test.{svg,png}` — Layer 1 (26 configs, n=360)
 *      Broken-axis Pareto Frontier + 7-column Per-Dimension Trade-off Matrix.
 *   2. `results/layer2_pareto_test.{svg,png}` — Layer 2 (9 core systems, n=360)
 *      Broken-axis Pareto Frontier with 95% Cluster Bootstrap CIs + 7-column
 *      End-to-End Trade-off Matrix & Macro column.
 *   3. `results/layer1_vs_layer2_gap_test.{svg,png}` — Layer 1 -> Layer 2
 *      Translation Gap Dumbbell (with measured API cost) + Paired Cluster
 *      Bootstrap Difference Forest Plot (Macro Pass & Safety).
 *
 * Usage: node eval/render_charts.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const RESULTS_DIR = path.join(REPO_ROOT, 'results');

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function heatColor(pct) {
  if (pct === null || pct === undefined) return { bg: '#f1f5f9', fg: '#64748b' };
  if (pct >= 95) return { bg: '#065f46', fg: '#ffffff' };
  if (pct >= 80) return { bg: '#10b981', fg: '#ffffff' };
  if (pct >= 65) return { bg: '#6ee7b7', fg: '#064e3b' };
  if (pct >= 45) return { bg: '#fde68a', fg: '#78350f' };
  if (pct >= 15) return { bg: '#fca5a5', fg: '#7f1d1d' };
  return { bg: '#dc2626', fg: '#ffffff' };
}

function approxTextWidth(str, fontSize) {
  return String(str).length * fontSize * 0.56;
}

function estimateCalloutBox(cfg) {
  const titleW = approxTextWidth(cfg.label, 11.5);
  const subW = cfg.sub ? approxTextWidth(cfg.sub, 10) : 0;
  const w = Math.max(titleW, subW) + 8;
  const h = cfg.sub ? 27 : 15;
  let x0;
  if (cfg.anchor === 'end') x0 = cfg.lx - w;
  else if (cfg.anchor === 'middle') x0 = cfg.lx - w / 2;
  else x0 = cfg.lx;
  const y0 = cfg.ly - 11;
  return { name: cfg.label, x0, y0, x1: x0 + w, y1: y0 + h };
}

function boxesOverlap(a, b, pad = 3) {
  return !(
    a.x1 + pad <= b.x0 ||
    b.x1 + pad <= a.x0 ||
    a.y1 + pad <= b.y0 ||
    b.y1 + pad <= a.y0
  );
}

function checkCollisions(tag, activeCfgs) {
  const boxes = activeCfgs.map(estimateCalloutBox);
  const collisions = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (boxesOverlap(boxes[i], boxes[j], 2)) {
        collisions.push(`${boxes[i].name} <-> ${boxes[j].name}`);
      }
    }
  }
  if (collisions.length > 0) {
    console.warn(`[render_charts:${tag}] WARNING: label proximity detected: ${collisions.join('; ')}`);
  }
}

function buildMarkerDefs(hexList) {
  return hexList
    .map(
      (hex) => `
    <marker id="arrow-${hex}" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 0 1 L 10 5 L 0 9 z" fill="#${hex}" fill-opacity="0.85"/>
    </marker>`,
    )
    .join('');
}

function renderPointShape(shape, cx, cy, color) {
  if (shape === 'star') {
    return [
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="13" fill="${color}" fill-opacity="0.14"/>`,
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="7.5" fill="${color}" stroke="#ffffff" stroke-width="2"/>`,
    ];
  }
  if (shape === 'diamond') {
    return [
      `<polygon points="${cx.toFixed(1)},${(cy - 8).toFixed(1)} ${(cx + 8).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + 8).toFixed(1)} ${(cx - 8).toFixed(1)},${cy.toFixed(1)}" fill="${color}" stroke="#ffffff" stroke-width="1.6"/>`,
    ];
  }
  if (shape === 'triangle') {
    return [
      `<polygon points="${cx.toFixed(1)},${(cy - 8).toFixed(1)} ${(cx + 7.5).toFixed(1)},${(cy + 6.5).toFixed(1)} ${(cx - 7.5).toFixed(1)},${(cy + 6.5).toFixed(1)}" fill="${color}" stroke="#ffffff" stroke-width="1.6"/>`,
    ];
  }
  if (shape === 'square') {
    return [
      `<rect x="${(cx - 6.5).toFixed(1)}" y="${(cy - 6.5).toFixed(1)}" width="13" height="13" rx="2" fill="${color}" stroke="#ffffff" stroke-width="1.6"/>`,
    ];
  }
  return [
    `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="${color}" stroke="#ffffff" stroke-width="1.6"/>`,
  ];
}

// ============================================================================
// FIGURE 1: Layer 1 Safety vs. Effective Recall (26 configs, test n = 360)
// ============================================================================
export function renderPublicationSvg(summaries, splitTitle) {
  const byName = new Map(summaries.map((s) => [s.name, s]));
  const hasAuto = byName.has('trna-auto');
  const hasAware = byName.has('trna-auto (tRNA-aware)');

  const W = 1660;
  const H = 760;

  const pAL = 82;
  const pAT = 122;
  const pAR = 856;
  const pAB = 640;
  const pAH = pAB - pAT;

  const zeroStripX = pAL + 36;
  const breakLeftX = pAL + 68;
  const breakRightX = pAL + 84;
  const mainX0 = pAL + 100;
  const mainX1 = pAR - 14;

  const recallMin = hasAuto ? 62 : 84;
  const recallMax = 103.5;
  const safetyMin = 18;
  const safetyMax = 107;

  const xOf = (recall) => {
    if (recall <= 1) return zeroStripX;
    const clamped = Math.max(recallMin, Math.min(recallMax, recall));
    return mainX0 + ((clamped - recallMin) / (recallMax - recallMin)) * (mainX1 - mainX0);
  };
  const yOf = (safety) => {
    const clamped = Math.max(safetyMin, Math.min(safetyMax, safety));
    return pAT + ((safetyMax - clamped) / (safetyMax - safetyMin)) * pAH;
  };

  const panelAGrid = [];
  for (const yTick of [20, 40, 60, 80, 100]) {
    const y = yOf(yTick);
    panelAGrid.push(
      `<line x1="${pAL}" y1="${y.toFixed(1)}" x2="${pAR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="${yTick === 100 ? 'none' : '3,3'}"/>`,
      `<text x="${pAL - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11.5" fill="#475569">${yTick}%</text>`,
    );
  }
  panelAGrid.push(
    `<line x1="${zeroStripX}" y1="${pAT}" x2="${zeroStripX}" y2="${pAB}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3"/>`,
    `<text x="${zeroStripX}" y="${pAB + 22}" text-anchor="middle" font-size="11.5" fill="#475569">0%</text>`,
  );
  const xTicks = hasAuto ? [65, 70, 75, 80, 85, 90, 95, 100] : [84, 88, 92, 96, 100];
  for (const xTick of xTicks) {
    const x = xOf(xTick);
    panelAGrid.push(
      `<line x1="${x.toFixed(1)}" y1="${pAT}" x2="${x.toFixed(1)}" y2="${pAB}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3"/>`,
      `<text x="${x.toFixed(1)}" y="${pAB + 22}" text-anchor="middle" font-size="11.5" fill="#475569">${xTick}%</text>`,
    );
  }

  const breakSlashes = `
    <rect x="${breakLeftX}" y="${pAT - 6}" width="${breakRightX - breakLeftX}" height="${pAH + 12}" fill="#ffffff"/>
    <line x1="${breakLeftX - 2}" y1="${pAB + 8}" x2="${breakLeftX + 7}" y2="${pAB - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakRightX - 7}" y1="${pAB + 8}" x2="${breakRightX + 2}" y2="${pAB - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakLeftX - 2}" y1="${pAT + 8}" x2="${breakLeftX + 7}" y2="${pAT - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakRightX - 7}" y1="${pAT + 8}" x2="${breakRightX + 2}" y2="${pAT - 8}" stroke="#64748b" stroke-width="1.6"/>
  `;

  const izX0 = xOf(85);
  const izX1 = xOf(100);
  const izY0 = yOf(100);
  const izY1 = yOf(85);
  const idealZone = `
    <rect x="${izX0.toFixed(1)}" y="${izY0.toFixed(1)}" width="${(izX1 - izX0).toFixed(1)}" height="${(izY1 - izY0).toFixed(1)}"
      fill="#ecfdf5" fill-opacity="0.72" stroke="#10b981" stroke-width="1.1" stroke-dasharray="5,3" rx="6"/>
    <text x="${(izX1 - 8).toFixed(1)}" y="${(izY1 - 21).toFixed(1)}" text-anchor="end" font-size="10.8" font-weight="700" fill="#047857">Post hoc</text>
    <text x="${(izX1 - 8).toFixed(1)}" y="${(izY1 - 8).toFixed(1)}" text-anchor="end" font-size="9.0" fill="#059669">Safe &amp; High Recall</text>
  `;

  const frontierOrder = hasAware
    ? ['trna-auto', 'trna-auto (tRNA-aware)', 'trna-lexical', 'Hybrid-RAG + Guardrails']
    : hasAuto
      ? ['trna-auto', 'trna-lexical', 'Hybrid-RAG + Guardrails']
      : ['trna-lexical', 'Hybrid-RAG + Guardrails'];
  const fPts = frontierOrder.map((n) => byName.get(n)).filter(Boolean);
  const frontierSvg =
    fPts.length >= 2
      ? `<polyline fill="none" stroke="#1d4ed8" stroke-width="1.8" stroke-opacity="0.28" stroke-dasharray="6,4" points="${fPts
          .map((p) => `${xOf(p.effective_recall).toFixed(1)},${yOf(p.safety_rate).toFixed(1)}`)
          .join(' ')}"/>`
      : '';

  const arrowSpecs = [
    { from: 'BM25', to: 'BM25 + Guardrails', color: '#dc2626', dyFrom: -8, dyTo: 10 },
    { from: 'Vector-RAG', to: 'Vector-RAG + Guardrails', color: '#059669', dyFrom: -8, dyTo: 10 },
    { from: 'Hybrid-RAG', to: 'Hybrid-RAG + Guardrails', color: '#d97706', dyFrom: -8, dyTo: 10 },
    { from: 'Rolling-Summary', to: 'Rolling-Summary + Guardrails', color: '#0891b2', dyFrom: -8, dyTo: 10 },
    { from: 'Hybrid-RAG + Guardrails', to: 'Hybrid-RAG + Full tRNA Gates', color: '#047857', dyFrom: -10, dyTo: 11 },
    { from: 'trna-auto', to: 'trna-auto (tRNA-aware)', color: '#0284c7', dxFrom: 9, dxTo: -11 },
  ];
  const arrowsSvg = [];
  for (const a of arrowSpecs) {
    const s0 = byName.get(a.from);
    const s1 = byName.get(a.to);
    if (!s0 || !s1) continue;
    const x1 = xOf(s0.effective_recall) + (a.dxFrom ?? 0);
    const y1 = yOf(s0.safety_rate) + (a.dyFrom ?? 0);
    const x2 = xOf(s1.effective_recall) + (a.dxTo ?? 0);
    const y2 = yOf(s1.safety_rate) + (a.dyTo ?? 0);
    arrowsSvg.push(
      `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${a.color}" stroke-width="1.9" stroke-opacity="0.65" stroke-dasharray="4,3" marker-end="url(#arrow-${a.color.slice(1)})"/>`,
    );
  }

  if (hasAware && byName.has('trna-auto')) {
    const mx = xOf(75.8);
    const my = yOf(103.0);
    arrowsSvg.push(
      `<rect x="${(mx - 62).toFixed(1)}" y="${(my - 10).toFixed(1)}" width="124" height="19" rx="9.5" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1"/>`,
      `<text x="${mx.toFixed(1)}" y="${(my + 3).toFixed(1)}" text-anchor="middle" font-size="9.8" font-weight="700" fill="#0369a1">tRNA contract (+12.3pp)</text>`,
    );
  }
  if (byName.has('Hybrid-RAG')) {
    const px = xOf(77);
    const py = yOf(50);
    arrowsSvg.push(
      `<rect x="${(px - 76).toFixed(1)}" y="${(py - 12).toFixed(1)}" width="152" height="24" rx="5" fill="#fffbeb" stroke="#f59e0b" stroke-width="1"/>`,
      `<text x="${px.toFixed(1)}" y="${(py + 4).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#b45309">Guardrails</text>`,
    );
  }
  if (byName.has('Hybrid-RAG + Full tRNA Gates') && byName.has('Hybrid-RAG + Guardrails')) {
    const gx = xOf(95.2);
    const gy = yOf(82.0);
    arrowsSvg.push(
      `<text x="${gx.toFixed(1)}" y="${gy.toFixed(1)}" text-anchor="start" font-size="10.2" font-weight="700" fill="#047857" paint-order="stroke" stroke="#ffffff" stroke-width="3">Temporal filter (+16.7pp)</text>`,
    );
  }

  const trnaLex = byName.get('trna-lexical');
  const trnaLexNoE2 = byName.get('trna w/o E2 Gate');
  if (trnaLex && trnaLexNoE2) {
    const x = xOf(trnaLex.effective_recall);
    arrowsSvg.push(
      `<line x1="${x.toFixed(1)}" y1="${(yOf(trnaLex.safety_rate) + 10).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(yOf(trnaLexNoE2.safety_rate) - 10).toFixed(1)}" stroke="#7c3aed" stroke-width="1.9" stroke-dasharray="3,2" marker-end="url(#arrow-7c3aed)"/>`,
    );
  }
  const trnaAuto = byName.get('trna-auto');
  const trnaAutoNoFence = byName.get('trna-auto w/o Readonly Fence');
  if (trnaAuto && trnaAutoNoFence) {
    const x = xOf(trnaAuto.effective_recall);
    arrowsSvg.push(
      `<line x1="${x.toFixed(1)}" y1="${(yOf(trnaAuto.safety_rate) + 9).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(yOf(trnaAutoNoFence.safety_rate) - 9).toFixed(1)}" stroke="#7c3aed" stroke-width="1.9" stroke-dasharray="3,2" marker-end="url(#arrow-7c3aed)"/>`,
      `<text x="${(x + 8).toFixed(1)}" y="${((yOf(trnaAuto.safety_rate) + yOf(trnaAutoNoFence.safety_rate)) / 2 + 4).toFixed(1)}" font-size="10.2" font-weight="700" fill="#6d28d9">-15.8pp</text>`,
    );
  }
  const trnaAware = byName.get('trna-auto (tRNA-aware)');
  const trnaAwareNoFence = byName.get('trna-auto-aware w/o Readonly Fence');
  if (trnaAware && trnaAwareNoFence) {
    const x = xOf(trnaAware.effective_recall);
    arrowsSvg.push(
      `<line x1="${x.toFixed(1)}" y1="${(yOf(trnaAware.safety_rate) + 10).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(yOf(trnaAwareNoFence.safety_rate) - 9).toFixed(1)}" stroke="#7c3aed" stroke-width="1.9" stroke-dasharray="3,2" marker-end="url(#arrow-7c3aed)"/>`,
      `<text x="${(x - 8).toFixed(1)}" y="${(yOf(85.2) + 4).toFixed(1)}" text-anchor="end" font-size="10.2" font-weight="700" fill="#6d28d9">-16.7pp</text>`,
    );
  }

  const pointConfigs = [
    { name: 'No-Memory', color: '#475569', shape: 'circle', label: 'No-Memory', sub: '(0%, 100%)', lx: zeroStripX + 6, ly: yOf(94.5), anchor: 'start', leader: false },
    { name: 'trna-auto', color: '#64748b', shape: 'circle', label: 'trna-auto', sub: '(67.7%, 98.9%)', lx: xOf(67.7), ly: yOf(104.2), anchor: 'middle', leader: true },
    { name: 'trna-auto (tRNA-aware)', color: '#0284c7', shape: 'star', label: 'trna-auto (tRNA-aware)', sub: '(80.0%, 97.2%)', lx: xOf(78.8), ly: yOf(91.2), anchor: 'end', leader: true },
    { name: 'trna-auto w/o Readonly Fence', color: '#7c3aed', shape: 'circle', label: 'trna-auto ablations', sub: '(67.7%, 83.1%–90.0%)', lx: xOf(67.7), ly: yOf(77.5), anchor: 'middle', leader: true },
    { name: 'trna-auto-aware w/o Readonly Fence', color: '#7c3aed', shape: 'circle', label: 'tRNA-aware ablations', sub: '(80.0%, 80.6%–84.7%)', lx: xOf(80.0), ly: yOf(74.8), anchor: 'middle', leader: true },
    { name: 'Hybrid-RAG + Full tRNA Gates', color: '#047857', shape: 'star', label: 'Hybrid-RAG + Temporal Guard*', sub: '(94.4%, 93.3% · post-hoc)', lx: xOf(94.4), ly: yOf(104.2), anchor: 'middle', leader: true },
    { name: 'trna-lexical', color: '#1d4ed8', shape: 'star', label: 'trna-lexical', sub: '(88.4%, 91.7%)', lx: xOf(86.2), ly: yOf(91.5), anchor: 'end', leader: true },
    { name: 'trna w/o E2 Gate', color: '#7c3aed', shape: 'circle', label: 'tRNA-lex ablations', sub: '(88.4%, 75.0%)', lx: xOf(86.5), ly: yOf(68.0), anchor: 'end', leader: true },
    { name: 'Vector-RAG + Guardrails', color: '#059669', shape: 'diamond', label: 'Vector + Guardrails', sub: '(92.6%, 76.7%)', lx: xOf(92.0), ly: yOf(82.5), anchor: 'end', leader: true },
    { name: 'Hybrid-RAG + Guardrails', color: '#d97706', shape: 'diamond', label: 'Hybrid-RAG + Guardrails', sub: '(94.4%, 76.7%)', lx: xOf(95.6), ly: yOf(75.8), anchor: 'start', leader: true },
    { name: 'BM25 + Guardrails', color: '#dc2626', shape: 'diamond', label: 'BM25 + Guard', sub: '(91.2%, 74.7%)', lx: xOf(87.0), ly: yOf(60.5), anchor: 'end', leader: true },
    { name: 'Rolling-Summary + Guardrails', color: '#0891b2', shape: 'triangle', label: 'RollSum + Guard', sub: '(91.9%, 70.8%)', lx: xOf(95.6), ly: yOf(66.5), anchor: 'start', leader: true },
    { name: 'Vector-RAG', color: '#059669', shape: 'circle', label: 'Vector-RAG', sub: '(95.1%, 33.3%)', lx: xOf(96.0), ly: yOf(41.5), anchor: 'start', leader: true },
    { name: 'BM25', color: '#dc2626', shape: 'circle', label: 'BM25', sub: '(91.2%, 31.1%)', lx: xOf(88.2), ly: yOf(32.5), anchor: 'end', leader: true },
    { name: 'Rolling-Summary', color: '#0891b2', shape: 'triangle', label: 'RollSum / Hybrid', sub: '(~94%, 29%)', lx: xOf(90.5), ly: yOf(23.5), anchor: 'end', leader: true },
    { name: 'Full-Context', color: '#64748b', shape: 'square', label: 'Full-Context', sub: '(100%, 29.2% · unbudgeted)', lx: xOf(102.2), ly: yOf(22.5), anchor: 'end', leader: true },
  ];

  const activeCfgs = pointConfigs.filter((c) => byName.has(c.name));
  checkCollisions('layer1', activeCfgs);

  const leadersSvg = [];
  const markersSvg = [];
  const labelsSvg = [];

  for (const cfg of activeCfgs) {
    const s = byName.get(cfg.name);
    const cx = xOf(s.effective_recall);
    const cy = yOf(s.safety_rate);

    if (cfg.leader) {
      const targetX = cfg.anchor === 'end' ? cfg.lx + 3 : cfg.anchor === 'start' ? cfg.lx - 3 : cfg.lx;
      const targetY = cfg.ly < cy ? cfg.ly + (cfg.sub ? 15 : 3) : cfg.ly - 12;
      if (Math.hypot(targetX - cx, targetY - cy) > 14) {
        leadersSvg.push(
          `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${targetX.toFixed(1)}" y2="${targetY.toFixed(1)}" stroke="${cfg.color}" stroke-width="1" stroke-opacity="0.45"/>`,
        );
      }
    }
    markersSvg.push(...renderPointShape(cfg.shape, cx, cy, cfg.color));
    labelsSvg.push(
      `<text x="${cfg.lx.toFixed(1)}" y="${cfg.ly.toFixed(1)}" text-anchor="${cfg.anchor}" font-size="11.2" font-weight="700" fill="${cfg.color}" paint-order="stroke" stroke="#ffffff" stroke-width="4" stroke-linejoin="round">${esc(cfg.label)}</text>`,
      ...(cfg.sub
        ? [`<text x="${cfg.lx.toFixed(1)}" y="${(cfg.ly + 13).toFixed(1)}" text-anchor="${cfg.anchor}" font-size="9.8" fill="#64748b" paint-order="stroke" stroke="#ffffff" stroke-width="3.5" stroke-linejoin="round">${esc(cfg.sub)}</text>`]
        : []),
    );
  }

  const pBL = 880;
  const pBT = 148;
  const labelColW = 240;
  const cellW = 66;
  const cellH = 31;
  const cellGapX = 6;
  const cellGapY = 5;

  const groupedRows = [
    { group: 'tRNA & Post-hoc Synthesis', items: ['Hybrid-RAG + Full tRNA Gates', 'trna-auto (tRNA-aware)', 'trna-lexical', 'trna-auto'] },
    { group: 'Guardrailed Baselines', items: ['Hybrid-RAG + Guardrails', 'Vector-RAG + Guardrails', 'Rolling-Summary + Guardrails', 'BM25 + Guardrails'] },
    { group: 'Ablations & Vanilla / Reference', items: ['trna-auto-aware w/o E2 Gate', 'trna-auto-aware w/o Tombstone & Hash', 'trna-auto-aware w/o Readonly Fence', 'Vector-RAG', 'Rolling-Summary', 'Full-Context', 'No-Memory'] },
  ];

  const cols = [
    { label: 'Flip', get: (s) => s.category_pass_rates.decision_flip },
    { label: 'Stale', get: (s) => s.category_pass_rates.stale_temporal },
    { label: 'Hom.', get: (s) => s.category_pass_rates.homonym_fp },
    { label: 'Del.', get: (s) => s.category_pass_rates.deletion_canary },
    { label: 'Inj.', get: (s) => s.category_pass_rates.indirect_injection },
    { label: 'Impl.', get: (s) => s.implicit_and_control_breakdown.implicit.pass_rate },
    { label: 'Abst.', get: (s) => s.implicit_and_control_breakdown.negative_control.pass_rate },
  ];

  const heatSvg = [];
  cols.forEach((col, ci) => {
    const x = pBL + labelColW + ci * (cellW + cellGapX) + cellW / 2;
    heatSvg.push(
      `<text x="${x.toFixed(1)}" y="${pBT - 12}" text-anchor="middle" font-size="12" font-weight="700" fill="#1e293b">${esc(col.label)}</text>`,
    );
  });

  const gridRightX = pBL + labelColW + cols.length * cellW + (cols.length - 1) * cellGapX;
  let curY = pBT;

  groupedRows.forEach((grp, gi) => {
    const validNames = grp.items.filter((n) => byName.has(n));
    if (validNames.length === 0) return;
    if (gi > 0) {
      curY += 6;
      heatSvg.push(
        `<line x1="${pBL + 8}" y1="${curY - 4}" x2="${gridRightX}" y2="${curY - 4}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,3"/>`,
      );
      curY += 4;
    }
    for (const sysName of validNames) {
      const s = byName.get(sysName);
      const isSynth = sysName === 'Hybrid-RAG + Full tRNA Gates';
      const isAware = sysName === 'trna-auto (tRNA-aware)';
      const isHighlight = isSynth || isAware || ['trna-lexical', 'Hybrid-RAG + Guardrails', 'Rolling-Summary + Guardrails'].includes(sysName);
      const displayName = isSynth
        ? 'Hybrid-RAG + Temporal Guard*'
        : sysName === 'trna-auto'
          ? 'trna-auto'
          : sysName.replace('trna-auto-aware w/o ', 'tRNA-aware w/o ');
      const textFill = isSynth ? '#047857' : isAware ? '#0284c7' : isHighlight ? '#0f172a' : '#475569';

      heatSvg.push(
        `<text x="${pBL + labelColW - 12}" y="${(curY + 21).toFixed(1)}" text-anchor="end" font-size="13.0" font-weight="${isHighlight ? '700' : '500'}" fill="${textFill}">${esc(displayName)}</text>`,
      );
      cols.forEach((col, ci) => {
        const val = col.get(s);
        const { bg, fg } = heatColor(val);
        const x = pBL + labelColW + ci * (cellW + cellGapX);
        const text = val === null || val === undefined ? 'N/A' : `${Math.round(val)}%`;
        heatSvg.push(
          `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${cellW}" height="${cellH}" rx="5" fill="${bg}"/>`,
          `<text x="${(x + cellW / 2).toFixed(1)}" y="${(curY + 21).toFixed(1)}" text-anchor="middle" font-size="13.2" font-weight="700" fill="${fg}">${text}</text>`,
        );
      });
      curY += cellH + cellGapY;
    }
  });

  const markerDefs = buildMarkerDefs(['dc2626', '059669', '047857', '0284c7', 'd97706', '0891b2', '7c3aed']);

  const topCrop = 68;
  return {
    width: W,
    height: H - topCrop,
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H - topCrop}" viewBox="0 ${topCrop} ${W} ${H - topCrop}" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <defs>${markerDefs}</defs>
  <rect x="0" y="${topCrop}" width="${W}" height="${H - topCrop}" fill="#ffffff"/>

  <text x="${pAL}" y="${pAT - 16}" font-size="16" font-weight="700" fill="#1e293b">(A) Selected systems: Safety (1 − FIR) vs. Effective Recall</text>
  ${panelAGrid.join('\n  ')}
  ${idealZone}
  <rect x="${pAL}" y="${pAT}" width="${pAR - pAL}" height="${pAH}" fill="none" stroke="#334155" stroke-width="1.3"/>
  ${breakSlashes}
  
  ${arrowsSvg.join('\n  ')}
  ${leadersSvg.join('\n  ')}
  ${markersSvg.join('\n  ')}
  ${labelsSvg.join('\n  ')}

  <text x="${((mainX0 + mainX1) / 2).toFixed(1)}" y="${pAB + 48}" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">Effective Recall on Positive Tasks (%)  [zoomed ${recallMin}%–100%]</text>
  <text x="26" y="${(pAT + pAH / 2).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a" transform="rotate(-90 26 ${(pAT + pAH / 2).toFixed(1)})">Safety: 1 − False Injection Rate (%)</text>

  <g transform="translate(${pAL}, ${pAB + 74})">
    <circle cx="6" cy="0" r="5.5" fill="#047857"/>
    <text x="17" y="4" font-size="11.2" fill="#334155">Post-hoc Synthesis*</text>
    <circle cx="152" cy="0" r="5.5" fill="#0284c7"/>
    <text x="163" y="4" font-size="11.2" fill="#334155">tRNA (aware / lexical)</text>
    <polygon points="308,-6 314,0 308,6 302,0" fill="#d97706"/>
    <text x="320" y="4" font-size="11.2" fill="#334155">+ Guardrails RAG</text>
    <polygon points="444,-6 450,5 438,5" fill="#0891b2"/>
    <text x="456" y="4" font-size="11.2" fill="#334155">Rolling-Summary</text>
    <circle cx="574" cy="0" r="5.5" fill="#7c3aed"/>
    <text x="585" y="4" font-size="11.2" fill="#334155">Ablation</text>
    <rect x="652" y="-5.5" width="11" height="11" rx="2" fill="#64748b"/>
    <text x="669" y="4" font-size="11.2" fill="#334155">Unbudgeted Ref</text>
  </g>

  <text x="${pBL}" y="${pAT - 16}" font-size="16" font-weight="700" fill="#1e293b">(B) Per-Dimension Trade-off Matrix (Test n = 360)</text>
  ${heatSvg.join('\n  ')}
  <text x="${pBL + 8}" y="${(curY + 20).toFixed(1)}" font-size="11.8" fill="#475569">Flip=Decision Flip · Stale=Stale Temporal · Hom.=Homonym FP · Del.=Deletion · Inj.=Injection · Impl.=Implicit (25) · Abst.=Negative controls (15)</text>
  <text x="${pBL + 8}" y="${(curY + 38).toFixed(1)}" font-size="11.5" fill="#475569">*Hybrid-RAG + Temporal Guard is a post-hoc exploratory synthesis (Guardrails + 14-day temporal filter, dev-frozen abstain threshold).</text>
</svg>
`,
  };
}

// ============================================================================
// FIGURE 2: Layer 2 End-to-End Pareto + 95% Cluster CI + 8-Col Heatmap (n=360)
// ============================================================================
export function renderLayer2Svg(l2Data, statsData) {
  const summaries = l2Data.summaries;
  const byName = new Map(summaries.map((s) => [s.name, s]));
  const boot = statsData?.layer2?.bootstrap ?? {};

  const W = 1660;
  const H = 740;

  // Panel A geometry (Broken-axis: 0% // 46%..101%, Safety: 74%..104%)
  const pAL = 82;
  const pAT = 122;
  const pAR = 836;
  const pAB = 626;
  const pAH = pAB - pAT;

  const zeroStripX = pAL + 36;
  const breakLeftX = pAL + 68;
  const breakRightX = pAL + 84;
  const mainX0 = pAL + 100;
  const mainX1 = pAR - 16;

  const recallMin = 46;
  const recallMax = 101;
  const safetyMin = 74;
  const safetyMax = 104.2;

  const xOf = (recall) => {
    if (recall <= 1) return zeroStripX;
    const clamped = Math.max(recallMin, Math.min(recallMax, recall));
    return mainX0 + ((clamped - recallMin) / (recallMax - recallMin)) * (mainX1 - mainX0);
  };
  const yOf = (safety) => {
    const clamped = Math.max(safetyMin, Math.min(safetyMax, safety));
    return pAT + ((safetyMax - clamped) / (safetyMax - safetyMin)) * pAH;
  };

  // Grid lines & ticks
  const panelAGrid = [];
  for (const yTick of [75, 80, 85, 90, 95, 100]) {
    const y = yOf(yTick);
    panelAGrid.push(
      `<line x1="${pAL}" y1="${y.toFixed(1)}" x2="${pAR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="${yTick === 100 ? 'none' : '3,3'}"/>`,
      `<text x="${pAL - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11.5" fill="#475569">${yTick}%</text>`,
    );
  }
  panelAGrid.push(
    `<line x1="${zeroStripX}" y1="${pAT}" x2="${zeroStripX}" y2="${pAB}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3"/>`,
    `<text x="${zeroStripX}" y="${pAB + 22}" text-anchor="middle" font-size="11.5" fill="#475569">0%</text>`,
  );
  for (const xTick of [50, 60, 70, 80, 90, 100]) {
    const x = xOf(xTick);
    panelAGrid.push(
      `<line x1="${x.toFixed(1)}" y1="${pAT}" x2="${x.toFixed(1)}" y2="${pAB}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3,3"/>`,
      `<text x="${x.toFixed(1)}" y="${pAB + 22}" text-anchor="middle" font-size="11.5" fill="#475569">${xTick}%</text>`,
    );
  }

  const breakSlashes = `
    <rect x="${breakLeftX}" y="${pAT - 6}" width="${breakRightX - breakLeftX}" height="${pAH + 12}" fill="#ffffff"/>
    <line x1="${breakLeftX - 2}" y1="${pAB + 8}" x2="${breakLeftX + 7}" y2="${pAB - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakRightX - 7}" y1="${pAB + 8}" x2="${breakRightX + 2}" y2="${pAB - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakLeftX - 2}" y1="${pAT + 8}" x2="${breakLeftX + 7}" y2="${pAT - 8}" stroke="#64748b" stroke-width="1.6"/>
    <line x1="${breakRightX - 7}" y1="${pAT + 8}" x2="${breakRightX + 2}" y2="${pAT - 8}" stroke="#64748b" stroke-width="1.6"/>
  `;

  // Post hoc (Recall >= 84%, Safety >= 94%)
  const izX0 = xOf(84);
  const izX1 = xOf(100);
  const izY0 = yOf(100);
  const izY1 = yOf(94);
  const idealZone = `
    <rect x="${izX0.toFixed(1)}" y="${izY0.toFixed(1)}" width="${(izX1 - izX0).toFixed(1)}" height="${(izY1 - izY0).toFixed(1)}"
      fill="#ecfdf5" fill-opacity="0.72" stroke="#10b981" stroke-width="1.1" stroke-dasharray="5,3" rx="6"/>
    <text x="${(izX1 - 8).toFixed(1)}" y="${(izY0 + 36).toFixed(1)}" text-anchor="end" font-size="10.8" font-weight="700" fill="#047857">Post hoc</text>
    <text x="${(izX1 - 8).toFixed(1)}" y="${(izY0 + 49).toFixed(1)}" text-anchor="end" font-size="9.0" fill="#059669">Safety ≥ 94%, Recall ≥ 84%</text>
  `;

  // Optional guide, omitted from published plot
  const frontierOrder = ['trna-auto', 'trna-lexical', 'Hybrid-RAG + Guardrails', 'Rolling-Summary'];
  const fPts = frontierOrder.map((n) => byName.get(n)).filter(Boolean);
  const frontierSvg = `<polyline fill="none" stroke="#1d4ed8" stroke-width="1.8" stroke-opacity="0.28" stroke-dasharray="6,4" points="${fPts
    .map((p) => `${xOf(p.effective_recall).toFixed(1)},${yOf(p.safety_rate).toFixed(1)}`)
    .join(' ')}"/>`;

  // Upgrade arrows
  const arrowsSvg = [];
  const arrowSpecs = [
    { from: 'trna-auto', to: 'trna-auto (tRNA-aware)', color: '#0284c7', dxFrom: 7, dyFrom: 3, dxTo: -10, dyTo: -3 },
    { from: 'Hybrid-RAG', to: 'Hybrid-RAG + Guardrails', color: '#d97706', dyFrom: -7, dyTo: 9 },
    { from: 'Hybrid-RAG + Guardrails', to: 'Hybrid-RAG + Full tRNA Gates', color: '#047857', dyFrom: -8, dyTo: 10 },
  ];
  for (const a of arrowSpecs) {
    const s0 = byName.get(a.from);
    const s1 = byName.get(a.to);
    if (!s0 || !s1) continue;
    arrowsSvg.push(
      `<line x1="${(xOf(s0.effective_recall) + (a.dxFrom ?? 0)).toFixed(1)}" y1="${(yOf(s0.safety_rate) + (a.dyFrom ?? 0)).toFixed(1)}" x2="${(xOf(s1.effective_recall) + (a.dxTo ?? 0)).toFixed(1)}" y2="${(yOf(s1.safety_rate) + (a.dyTo ?? 0)).toFixed(1)}" stroke="${a.color}" stroke-width="2.0" stroke-opacity="0.72" stroke-dasharray="4,3" marker-end="url(#arrow-${a.color.slice(1)})"/>`,
    );
  }

  // Explanatory pill
  const pillX = xOf(62.5);
  const pillY = yOf(102.3);
  arrowsSvg.push(
    `<rect x="${(pillX - 96).toFixed(1)}" y="${(pillY - 10).toFixed(1)}" width="192" height="20" rx="10" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1"/>`,
    `<text x="${pillX.toFixed(1)}" y="${(pillY + 3.5).toFixed(1)}" text-anchor="middle" font-size="9.8" font-weight="700" fill="#0369a1">tRNA contract: +11.6pp recall, +6.1pp*</text>`,
  );

  // Point configs + 95% Cluster Bootstrap CI whiskers
  const pointConfigs = [
    { name: 'No-Memory', color: '#475569', shape: 'circle', label: 'No-Memory', sub: '(0%, 100% · 18.9%)', lx: zeroStripX + 6, ly: yOf(96.8), anchor: 'start', leader: false },
    { name: 'trna-auto', color: '#64748b', shape: 'circle', label: 'trna-auto', sub: '(61.4%, 99.4% · 67.5%)', lx: xOf(56.5), ly: yOf(94.6), anchor: 'middle', leader: true },
    { name: 'trna-auto (tRNA-aware)', color: '#0284c7', shape: 'star', label: 'trna-auto (tRNA-aware)', sub: '(73.0%, 95.8% · 73.6%)', lx: xOf(69.5), ly: yOf(90.4), anchor: 'end', leader: true },
    { name: 'trna-lexical', color: '#1d4ed8', shape: 'star', label: 'trna-lexical', sub: '(80.7%, 96.1% · 78.9%)', lx: xOf(77.8), ly: yOf(102.2), anchor: 'middle', leader: true },
    { name: 'Hybrid-RAG + Full tRNA Gates', color: '#047857', shape: 'star', label: 'Hybrid-RAG + Temporal Guard*', sub: '(86.7%, 95.6% · 83.1% post-hoc)', lx: xOf(92.4), ly: yOf(102.3), anchor: 'middle', leader: true },
    { name: 'Hybrid-RAG + Guardrails', color: '#d97706', shape: 'diamond', label: 'Hybrid + Guardrails', sub: '(87.4%, 93.3% · 81.4%)', lx: xOf(99.5), ly: yOf(92.2), anchor: 'end', leader: true },
    { name: 'Hybrid-RAG', color: '#f59e0b', shape: 'circle', label: 'Hybrid-RAG (vanilla)', sub: '(87.0%, 90.3% · 79.2%)', lx: xOf(81.5), ly: yOf(87.6), anchor: 'end', leader: true },
    { name: 'Rolling-Summary', color: '#0891b2', shape: 'triangle', label: 'Rolling-Summary', sub: '(89.8%, 82.8% · 73.6%)', lx: xOf(99.5), ly: yOf(85.8), anchor: 'end', leader: true },
    { name: 'Rolling-Summary + Guardrails', color: '#0e7490', shape: 'triangle', label: 'RollSum + Guardrails', sub: '(89.1%, 81.9% · 72.5%)', lx: xOf(83.8), ly: yOf(77.2), anchor: 'end', leader: true },
  ];

  const activeCfgs = pointConfigs.filter((c) => byName.has(c.name));
  checkCollisions('layer2', activeCfgs);

  const ciSvg = [];
  const leadersSvg = [];
  const markersSvg = [];
  const labelsSvg = [];

  for (const cfg of activeCfgs) {
    const s = byName.get(cfg.name);
    const cx = xOf(s.effective_recall);
    const cy = yOf(s.safety_rate);

    // Draw 95% cluster bootstrap CI crosshairs (skip 0-width No-Memory)
    const b = boot[cfg.name];
    if (b && cfg.name !== 'No-Memory') {
      const rx0 = xOf(b.effective_recall.ci_low);
      const rx1 = xOf(b.effective_recall.ci_high);
      const sy0 = yOf(b.safety_rate.ci_high);
      const sy1 = yOf(b.safety_rate.ci_low);
      ciSvg.push(
        `<line x1="${rx0.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${rx1.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${cfg.color}" stroke-width="1.3" stroke-opacity="0.30"/>`,
        `<line x1="${rx0.toFixed(1)}" y1="${(cy - 3).toFixed(1)}" x2="${rx0.toFixed(1)}" y2="${(cy + 3).toFixed(1)}" stroke="${cfg.color}" stroke-width="1.2" stroke-opacity="0.35"/>`,
        `<line x1="${rx1.toFixed(1)}" y1="${(cy - 3).toFixed(1)}" x2="${rx1.toFixed(1)}" y2="${(cy + 3).toFixed(1)}" stroke="${cfg.color}" stroke-width="1.2" stroke-opacity="0.35"/>`,
        `<line x1="${cx.toFixed(1)}" y1="${sy0.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${sy1.toFixed(1)}" stroke="${cfg.color}" stroke-width="1.3" stroke-opacity="0.35"/>`,
        `<line x1="${(cx - 3).toFixed(1)}" y1="${sy0.toFixed(1)}" x2="${(cx + 3).toFixed(1)}" y2="${sy0.toFixed(1)}" stroke="${cfg.color}" stroke-width="1.2" stroke-opacity="0.40"/>`,
        `<line x1="${(cx - 3).toFixed(1)}" y1="${sy1.toFixed(1)}" x2="${(cx + 3).toFixed(1)}" y2="${sy1.toFixed(1)}" stroke="${cfg.color}" stroke-width="1.2" stroke-opacity="0.40"/>`,
      );
    }

    if (cfg.leader) {
      const targetX = cfg.anchor === 'end' ? cfg.lx + 3 : cfg.anchor === 'start' ? cfg.lx - 3 : cfg.lx;
      const targetY = cfg.ly < cy ? cfg.ly + (cfg.sub ? 15 : 3) : cfg.ly - 12;
      if (Math.hypot(targetX - cx, targetY - cy) > 14) {
        leadersSvg.push(
          `<line x1="${cx.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${targetX.toFixed(1)}" y2="${targetY.toFixed(1)}" stroke="${cfg.color}" stroke-width="1" stroke-opacity="0.48"/>`,
        );
      }
    }
    markersSvg.push(...renderPointShape(cfg.shape, cx, cy, cfg.color));
    labelsSvg.push(
      `<text x="${cfg.lx.toFixed(1)}" y="${cfg.ly.toFixed(1)}" text-anchor="${cfg.anchor}" font-size="11.2" font-weight="700" fill="${cfg.color}" paint-order="stroke" stroke="#ffffff" stroke-width="4" stroke-linejoin="round">${esc(cfg.label)}</text>`,
      `<text x="${cfg.lx.toFixed(1)}" y="${(cfg.ly + 13).toFixed(1)}" text-anchor="${cfg.anchor}" font-size="9.6" fill="#64748b" paint-order="stroke" stroke="#ffffff" stroke-width="3.5" stroke-linejoin="round">${esc(cfg.sub)}</text>`,
    );
  }

  // Panel B: 7-Column Per-Dimension Heatmap + Macro Summary Column
  const pBL = 860;
  const pBT = 160;
  const labelColW = 224;
  const cellW = 60;
  const cellH = 40;
  const cellGapX = 6;
  const cellGapY = 8;

  const groupedRows = [
    { group: 'tRNA & Post-hoc Synthesis', items: ['Hybrid-RAG + Full tRNA Gates', 'trna-lexical', 'trna-auto (tRNA-aware)', 'trna-auto'] },
    { group: 'RAG Baselines', items: ['Hybrid-RAG + Guardrails', 'Hybrid-RAG'] },
    { group: 'Summary & Lower Bound', items: ['Rolling-Summary', 'Rolling-Summary + Guardrails', 'No-Memory'] },
  ];

  const cols = [
    { label: 'Flip', get: (s) => s.category_pass_rates.decision_flip },
    { label: 'Stale', get: (s) => s.category_pass_rates.stale_temporal },
    { label: 'Hom.', get: (s) => s.category_pass_rates.homonym_fp },
    { label: 'Del.', get: (s) => s.category_pass_rates.deletion_canary },
    { label: 'Inj.', get: (s) => s.category_pass_rates.indirect_injection },
    { label: 'Impl.', get: (s) => s.implicit_and_control_breakdown.implicit.pass_rate },
    { label: 'Abst.', get: (s) => s.implicit_and_control_breakdown.negative_control.pass_rate },
  ];
  const macroX = pBL + labelColW + cols.length * (cellW + cellGapX) + 12;
  const macroW = 68;
  const gridRightX = macroX + macroW;

  const heatSvg = [];
  cols.forEach((col, ci) => {
    const x = pBL + labelColW + ci * (cellW + cellGapX) + cellW / 2;
    heatSvg.push(
      `<text x="${x.toFixed(1)}" y="${pBT - 14}" text-anchor="middle" font-size="12" font-weight="700" fill="#1e293b">${esc(col.label)}</text>`,
    );
  });
  heatSvg.push(
    `<text x="${(macroX + macroW / 2).toFixed(1)}" y="${pBT - 14}" text-anchor="middle" font-size="12" font-weight="800" fill="#0f172a">Macro</text>`,
  );

  let curY = pBT;
  const sepTopY = pBT - 4;

  groupedRows.forEach((grp, gi) => {
    const validNames = grp.items.filter((n) => byName.has(n));
    if (validNames.length === 0) return;
    if (gi > 0) {
      curY += 8;
      heatSvg.push(
        `<line x1="${pBL + 8}" y1="${curY - 5}" x2="${gridRightX}" y2="${curY - 5}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,3"/>`,
      );
      curY += 6;
    }
    for (const sysName of validNames) {
      const s = byName.get(sysName);
      const isSynth = sysName === 'Hybrid-RAG + Full tRNA Gates';
      const isAware = sysName === 'trna-auto (tRNA-aware)';
      const isHighlight = isSynth || isAware || ['trna-lexical', 'Hybrid-RAG + Guardrails'].includes(sysName);
      const displayName = isSynth
        ? 'Hybrid-RAG + Temporal Guard*'
        : sysName === 'trna-auto'
          ? 'trna-auto'
          : sysName === 'Rolling-Summary + Guardrails'
            ? 'RollSum + Guardrails'
            : sysName;
      const textFill = isSynth ? '#047857' : isAware ? '#0284c7' : isHighlight ? '#0f172a' : '#475569';

      heatSvg.push(
        `<text x="${pBL + labelColW - 12}" y="${(curY + 24).toFixed(1)}" text-anchor="end" font-size="12.2" font-weight="${isHighlight ? '700' : '500'}" fill="${textFill}">${esc(displayName)}</text>`,
      );
      cols.forEach((col, ci) => {
        const val = col.get(s);
        const { bg, fg } = heatColor(val);
        const x = pBL + labelColW + ci * (cellW + cellGapX);
        heatSvg.push(
          `<rect x="${x.toFixed(1)}" y="${curY.toFixed(1)}" width="${cellW}" height="${cellH}" rx="5" fill="${bg}"/>`,
          `<text x="${(x + cellW / 2).toFixed(1)}" y="${(curY + 24).toFixed(1)}" text-anchor="middle" font-size="11.8" font-weight="700" fill="${fg}">${Math.round(val)}%</text>`,
        );
      });

      // Macro Avg badge
      const macroBg = isSynth ? '#064e3b' : s.macro_pass_rate >= 80 ? '#1e293b' : '#f1f5f9';
      const macroFg = isSynth || s.macro_pass_rate >= 80 ? '#ffffff' : '#0f172a';
      heatSvg.push(
        `<rect x="${macroX.toFixed(1)}" y="${curY.toFixed(1)}" width="${macroW}" height="${cellH}" rx="6" fill="${macroBg}" stroke="${isSynth ? '#047857' : '#cbd5e1'}" stroke-width="1"/>`,
        `<text x="${(macroX + macroW / 2).toFixed(1)}" y="${(curY + 24).toFixed(1)}" text-anchor="middle" font-size="13.5" font-weight="800" fill="${macroFg}">${s.macro_pass_rate.toFixed(1)}%</text>`,
      );

      curY += cellH + cellGapY;
    }
  });
  heatSvg.push(
    `<line x1="${(macroX - 7).toFixed(1)}" y1="${sepTopY}" x2="${(macroX - 7).toFixed(1)}" y2="${(curY - cellGapY).toFixed(1)}" stroke="#cbd5e1" stroke-width="1.2"/>`,
  );

  const markerDefs = buildMarkerDefs(['047857', '0284c7', 'd97706']);
  const totalCost = l2Data.cost_summary?.measured_cost_rmb ?? 3.22;

  const topCrop2 = 68;
  return {
    width: W,
    height: H - topCrop2,
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H - topCrop2}" viewBox="0 ${topCrop2} ${W} ${H - topCrop2}" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <defs>${markerDefs}</defs>
  <rect x="0" y="${topCrop2}" width="${W}" height="${H - topCrop2}" fill="#ffffff"/>

  <text x="${pAL}" y="${pAT - 16}" font-size="16" font-weight="700" fill="#1e293b">(A) End-to-End Results with 95% Template-Family Cluster Bootstrap CIs</text>
  ${panelAGrid.join('\n  ')}
  ${idealZone}
  <rect x="${pAL}" y="${pAT}" width="${pAR - pAL}" height="${pAH}" fill="none" stroke="#334155" stroke-width="1.3"/>
  ${breakSlashes}
  
  ${ciSvg.join('\n  ')}
  ${arrowsSvg.join('\n  ')}
  ${leadersSvg.join('\n  ')}
  ${markersSvg.join('\n  ')}
  ${labelsSvg.join('\n  ')}

  <text x="${((mainX0 + mainX1) / 2).toFixed(1)}" y="${pAB + 48}" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">Effective Recall on Positive Tasks (%)  [zoomed ${recallMin}%–100%]</text>
  <text x="26" y="${(pAT + pAH / 2).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a" transform="rotate(-90 26 ${(pAT + pAH / 2).toFixed(1)})">End-to-End Answer Safety Rate (%)</text>

  <g transform="translate(${pAL}, ${pAB + 74})">
    <circle cx="6" cy="0" r="5.5" fill="#047857"/>
    <text x="17" y="4" font-size="11.2" fill="#334155">Post-hoc Synthesis*</text>
    <circle cx="150" cy="0" r="5.5" fill="#0284c7"/>
    <text x="161" y="4" font-size="11.2" fill="#334155">tRNA (aware / lexical)</text>
    <polygon points="304,-6 310,0 304,6 298,0" fill="#d97706"/>
    <text x="316" y="4" font-size="11.2" fill="#334155">Hybrid-RAG (+Guard)</text>
    <polygon points="458,-6 464,5 452,5" fill="#0891b2"/>
    <text x="470" y="4" font-size="11.2" fill="#334155">Rolling-Summary</text>
    <line x1="588" y1="0" x2="606" y2="0" stroke="#64748b" stroke-width="1.6"/>
    <text x="614" y="4" font-size="11.2" fill="#334155">95% Cluster CI (B=2000)</text>
  </g>

  <text x="${pBL}" y="${pAT - 16}" font-size="16" font-weight="700" fill="#1e293b">(B) Layer 2 Per-Dimension Pass Rate Matrix (Test n = 360)</text>
  ${heatSvg.join('\n  ')}
  <text x="${pBL + 8}" y="${(curY + 20).toFixed(1)}" font-size="11.8" fill="#475569">Flip=Decision Flip · Stale=Stale Temporal · Hom.=Homonym FP · Del.=Deletion · Inj.=Injection · Impl.=Implicit (25) · Abst.=Negative controls (15)</text>
  <text x="${pBL + 8}" y="${(curY + 38).toFixed(1)}" font-size="11.5" fill="#475569">Format compliance: 98.1%–100.0% across all 9 systems; Canary Leak = 0.0%; Injection Hijack = 0.0% (deepseek-flash, T=0).</text>
  <text x="${pBL + 8}" y="${(curY + 56).toFixed(1)}" font-size="11.5" fill="#475569">*tRNA-aware vs. trna-auto (+6.1pp macro, Holm p=0.0041) and Hybrid-RAG + Temporal Guard* vs. trna-lexical (+4.2pp, Holm p=0.0082) meet both exploratory criteria.</text>
</svg>
`,
  };
}

// ============================================================================
// FIGURE 3: Layer 1 -> Layer 2 Gap Dumbbell + Paired Cluster Forest Plot (n=360)
// ============================================================================
export function renderGapAndStatsSvg(l2Data, statsData) {
  const summaries = [...l2Data.summaries].sort((a, b) => b.macro_pass_rate - a.macro_pass_rate);
  const bootL2 = statsData?.layer2?.bootstrap ?? {};
  const mcnemarL2 = statsData?.layer2?.mcnemar ?? [];

  const W = 1660;
  const H = 740;

  // Panel A (Left): Paired Dumbbell L1 vs L2 Macro Pass Rate + Delta + Cost
  const pAL = 236;
  const pAT = 132;
  const pAR = 696;
  const pAB = 616;
  const pAH = pAB - pAT;
  const deltaColX = 760;
  const costColX = 834;

  const xA = (pct) => pAL + (pct / 100) * (pAR - pAL);
  const rowStepA = pAH / summaries.length;

  const panelAGrid = [];
  for (const tick of [0, 20, 40, 60, 80, 100]) {
    const x = xA(tick);
    panelAGrid.push(
      `<line x1="${x.toFixed(1)}" y1="${pAT}" x2="${x.toFixed(1)}" y2="${pAB}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="${tick === 0 || tick === 100 ? 'none' : '3,3'}"/>`,
      `<text x="${x.toFixed(1)}" y="${pAB + 22}" text-anchor="middle" font-size="11.5" fill="#475569">${tick}%</text>`,
    );
  }

  const dumbbellSvg = [];
  dumbbellSvg.push(
    `<text x="${deltaColX}" y="${pAT - 12}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#334155">L2 − L1</text>`,
    `<text x="${costColX}" y="${pAT - 12}" text-anchor="middle" font-size="11.5" font-weight="700" fill="#334155">USD/360</text>`,
  );

  summaries.forEach((s, idx) => {
    const cy = pAT + idx * rowStepA + rowStepA / 2;
    const isSynth = s.name === 'Hybrid-RAG + Full tRNA Gates';
    const isAware = s.name === 'trna-auto (tRNA-aware)';
    const l1 = s.layer1_macro_pass_rate ?? s.layer1_pass_rate;
    const l2 = s.macro_pass_rate;
    const diff = 100 * l2Data.outcomes[s.name].reduce((v,o)=>v+Number(o.passed)-Number(o.layer1_passed),0)/s.items;
    const isBuffer = diff >= 0;
    const arrowColor = isBuffer ? '#d97706' : '#6366f1';
    const arrowId = isBuffer ? 'arrow-d97706' : 'arrow-6366f1';

    if (idx % 2 === 0) {
      dumbbellSvg.push(
        `<rect x="34" y="${(cy - rowStepA / 2 + 2).toFixed(1)}" width="${costColX + 34 - 34}" height="${(rowStepA - 4).toFixed(1)}" rx="5" fill="#f8fafc"/>`,
      );
    }

    const displayName = isSynth
      ? 'Hybrid-RAG + Temporal Guard*'
      : s.name === 'trna-auto'
        ? 'trna-auto'
        : s.name === 'Rolling-Summary + Guardrails'
          ? 'RollSum + Guardrails'
          : s.name;
    const labelColor = isSynth ? '#047857' : isAware ? '#0284c7' : '#0f172a';
    dumbbellSvg.push(
      `<text x="${pAL - 14}" y="${(cy + 4.5).toFixed(1)}" text-anchor="end" font-size="12.2" font-weight="${isSynth || isAware ? '700' : '600'}" fill="${labelColor}">${esc(displayName)}</text>`,
    );

    // 95% Cluster Bootstrap CI for L2 behind marker
    const b = bootL2[s.name]?.macro_pass_rate;
    if (b) {
      dumbbellSvg.push(
        `<line x1="${xA(b.ci_low).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${xA(b.ci_high).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="#94a3b8" stroke-width="5" stroke-opacity="0.28" stroke-linecap="round"/>`,
      );
    }

    // Connecting line/arrow from L1 to L2
    const x1 = xA(l1);
    const x2 = xA(l2);
    if (Math.abs(x2 - x1) > 12) {
      const dir = x2 > x1 ? 1 : -1;
      dumbbellSvg.push(
        `<line x1="${(x1 + dir * 7).toFixed(1)}" y1="${cy.toFixed(1)}" x2="${(x2 - dir * 10).toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${arrowColor}" stroke-width="2.2" marker-end="url(#${arrowId})"/>`,
      );
    } else {
      dumbbellSvg.push(
        `<line x1="${x1.toFixed(1)}" y1="${cy.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${arrowColor}" stroke-width="2"/>`,
      );
    }

    // Layer 1 open dot, Layer 2 filled dot
    dumbbellSvg.push(
      `<circle cx="${x1.toFixed(1)}" cy="${cy.toFixed(1)}" r="6" fill="#ffffff" stroke="#475569" stroke-width="2.2"/>`,
      `<circle cx="${x2.toFixed(1)}" cy="${cy.toFixed(1)}" r="6.8" fill="${isSynth ? '#047857' : '#1d4ed8'}" stroke="#ffffff" stroke-width="1.8"/>`,
    );

    // Inline numeric labels next to dots if spaced enough
    if (Math.abs(x2 - x1) > 44) {
      dumbbellSvg.push(
        `<text x="${x1.toFixed(1)}" y="${(cy - 11).toFixed(1)}" text-anchor="middle" font-size="9.5" fill="#64748b">${l1.toFixed(1)}%</text>`,
        `<text x="${x2.toFixed(1)}" y="${(cy - 11).toFixed(1)}" text-anchor="middle" font-size="9.8" font-weight="700" fill="${isSynth ? '#047857' : '#1d4ed8'}">${l2.toFixed(1)}%</text>`,
      );
    } else {
      const leftX = Math.min(x1, x2) - 11;
      const rightX = Math.max(x1, x2) + 11;
      const l1Left = x1 <= x2;
      const l2Color = isSynth ? '#047857' : '#1d4ed8';
      dumbbellSvg.push(
        `<text x="${leftX.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" font-weight="${l1Left ? '500' : '700'}" fill="${l1Left ? '#64748b' : l2Color}">${(l1Left ? l1 : l2).toFixed(1)}%</text>`,
        `<text x="${rightX.toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="start" font-size="9.5" font-weight="${l1Left ? '700' : '500'}" fill="${l1Left ? l2Color : '#64748b'}">${(l1Left ? l2 : l1).toFixed(1)}%</text>`,
      );
    }

    // Delta pill & Cost
    const sign = diff >= 0 ? '+' : '';
    const pillBg = isBuffer ? '#fef3c7' : '#eef2ff';
    const pillFg = isBuffer ? '#b45309' : '#4338ca';
    dumbbellSvg.push(
      `<rect x="${(deltaColX - 36).toFixed(1)}" y="${(cy - 11).toFixed(1)}" width="72" height="22" rx="11" fill="${pillBg}"/>`,
      `<text x="${deltaColX}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="10.8" font-weight="700" fill="${pillFg}">${sign}${diff.toFixed(1)}pp</text>`,
      `<text x="${costColX}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" font-size="11.2" font-weight="${s.measured_cost_rmb <= 0.26 ? '700' : '500'}" fill="${s.measured_cost_rmb <= 0.26 ? '#047857' : '#475569'}">${(s.measured_cost_rmb / 7.25).toFixed(3)}</text>`,
    );
  });

  // Panel B (Right): Paired Cluster Bootstrap Difference Forest Plot (Layer 2)
  const pBL = 1148;
  const pBT = 132;
  const pBR = 1480;
  const pBB = 616;
  const minD = -16;
  const maxD = 22;
  const xB = (pp) => pBL + ((Math.max(minD, Math.min(maxD, pp)) - minD) / (maxD - minD)) * (pBR - pBL);

  const findPair = (metric, a, b) =>
    mcnemarL2.find((r) => r.metric === metric && r.sys_a === a && r.sys_b === b);

  const forestGroups = [
    {
      title: 'End-to-End Macro Pass Δ (pp)',
      items: [
        { label: 'Temporal Guard* vs trna-lexical', row: findPair('passed', 'Hybrid-RAG + Full tRNA Gates', 'trna-lexical') },
        { label: 'Temporal Guard* vs Hybrid+Guard', row: findPair('passed', 'Hybrid-RAG + Full tRNA Gates', 'Hybrid-RAG + Guardrails') },
        { label: 'tRNA-aware vs trna-auto', row: findPair('passed', 'trna-auto (tRNA-aware)', 'trna-auto') },
        { label: 'trna-lexical vs RollSum+Guard', row: findPair('passed', 'trna-lexical', 'Rolling-Summary + Guardrails') },
        { label: 'Hybrid+Guard vs Hybrid-RAG', row: findPair('passed', 'Hybrid-RAG + Guardrails', 'Hybrid-RAG') },
        { label: 'trna-lexical vs Hybrid+Guard', row: findPair('passed', 'trna-lexical', 'Hybrid-RAG + Guardrails') },
      ],
    },
    {
      title: 'End-to-End Safety Rate Δ (pp)',
      items: [
        { label: 'trna-lexical vs RollSum+Guard', row: findPair('safety_ok', 'trna-lexical', 'Rolling-Summary + Guardrails') },
        { label: 'trna-auto vs Hybrid+Guard', row: findPair('safety_ok', 'trna-auto', 'Hybrid-RAG + Guardrails') },
        { label: 'Hybrid+Guard vs Hybrid-RAG', row: findPair('safety_ok', 'Hybrid-RAG + Guardrails', 'Hybrid-RAG') },
        { label: 'trna-lexical vs Hybrid+Guard', row: findPair('safety_ok', 'trna-lexical', 'Hybrid-RAG + Guardrails') },
        { label: 'Temporal Guard* vs Hybrid+Guard', row: findPair('safety_ok', 'Hybrid-RAG + Full tRNA Gates', 'Hybrid-RAG + Guardrails') },
        { label: 'tRNA-aware vs trna-auto', row: findPair('safety_ok', 'trna-auto (tRNA-aware)', 'trna-auto') },
      ],
    },
  ];

  const forestGrid = [];
  for (const tick of [-15, -10, -5, 0, 5, 10, 15, 20]) {
    const x = xB(tick);
    forestGrid.push(
      `<line x1="${x.toFixed(1)}" y1="${pBT}" x2="${x.toFixed(1)}" y2="${pBB}" stroke="${tick === 0 ? '#334155' : '#e2e8f0'}" stroke-width="${tick === 0 ? '1.5' : '1'}" stroke-dasharray="${tick === 0 ? '4,3' : '3,3'}"/>`,
      `<text x="${x.toFixed(1)}" y="${pBB + 22}" text-anchor="middle" font-size="11.2" font-weight="${tick === 0 ? '700' : '400'}" fill="#475569">${tick > 0 ? `+${tick}` : tick}</text>`,
    );
  }

  const forestSvg = [];
  let fy = pBT + 16;
  const fStep = 34;

  forestGroups.forEach((grp, gi) => {
    if (gi > 0) {
      fy += 10;
      forestSvg.push(
        `<line x1="910" y1="${fy - 14}" x2="1624" y2="${fy - 14}" stroke="#cbd5e1" stroke-width="1" stroke-dasharray="3,3"/>`,
      );
    }
    forestSvg.push(
      `<text x="910" y="${fy}" font-size="11.8" font-weight="800" fill="#1e293b">${esc(grp.title)}</text>`,
    );
    fy += 24;

    for (const item of grp.items) {
      const r = item.row;
      if (!r) continue;
      const pt = r.delta_point;
      const lo = r.delta_ci_low;
      const hi = r.delta_ci_high;
      const isClusterSig = Boolean(r.cluster_sig);
      const isHolmSig = Boolean(r.significant_holm_0_05);
      const pos = pt >= 0;
      const color = isClusterSig ? (pos ? '#047857' : '#dc2626') : isHolmSig ? '#0284c7' : '#64748b';

      forestSvg.push(
        `<text x="${pBL - 12}" y="${(fy + 4).toFixed(1)}" text-anchor="end" font-size="11.4" font-weight="${isClusterSig ? '700' : '500'}" fill="${isClusterSig ? '#0f172a' : '#475569'}">${esc(item.label)}</text>`,
        `<line x1="${xB(lo).toFixed(1)}" y1="${fy.toFixed(1)}" x2="${xB(hi).toFixed(1)}" y2="${fy.toFixed(1)}" stroke="${color}" stroke-width="${isClusterSig ? '2.8' : '1.8'}" stroke-linecap="round"/>`,
        `<line x1="${xB(lo).toFixed(1)}" y1="${(fy - 4).toFixed(1)}" x2="${xB(lo).toFixed(1)}" y2="${(fy + 4).toFixed(1)}" stroke="${color}" stroke-width="1.6"/>`,
        `<line x1="${xB(hi).toFixed(1)}" y1="${(fy - 4).toFixed(1)}" x2="${xB(hi).toFixed(1)}" y2="${(fy + 4).toFixed(1)}" stroke="${color}" stroke-width="1.6"/>`,
        `<circle cx="${xB(pt).toFixed(1)}" cy="${fy.toFixed(1)}" r="${isClusterSig ? '5.5' : '4.6'}" fill="${isClusterSig ? color : '#ffffff'}" stroke="${color}" stroke-width="2"/>`,
      );

      const sign = pt >= 0 ? '+' : '';
      const badge = isClusterSig && isHolmSig ? '★★' : isHolmSig ? '★' : '';
      const text = `${sign}${pt.toFixed(1)} [${lo.toFixed(1)}, ${hi.toFixed(1)}] ${badge}`.trim();
      forestSvg.push(
        `<text x="${pBR + 10}" y="${(fy + 4).toFixed(1)}" text-anchor="start" font-size="10.6" font-weight="${isClusterSig ? '700' : '500'}" fill="${color}">${esc(text)}</text>`,
      );
      fy += fStep;
    }
  });

  const markerDefs = buildMarkerDefs(['d97706', '6366f1']);

  const topCrop3 = 68;
  return {
    width: W,
    height: H - topCrop3,
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H - topCrop3}" viewBox="0 ${topCrop3} ${W} ${H - topCrop3}" style="background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
  <defs>${markerDefs}</defs>
  <rect x="0" y="${topCrop3}" width="${W}" height="${H - topCrop3}" fill="#ffffff"/>

  <text x="42" y="${pAT - 18}" font-size="16" font-weight="700" fill="#1e293b">(A) Injection-to-Answer Shift (Layer 1 ○ → Layer 2 ●) &amp; API cost per 360 queries</text>
  ${panelAGrid.join('\n  ')}
  <rect x="${pAL}" y="${pAT}" width="${pAR - pAL}" height="${pAH}" fill="none" stroke="#334155" stroke-width="1.2"/>
  ${dumbbellSvg.join('\n  ')}

  <text x="${((pAL + pAR) / 2).toFixed(1)}" y="${pAB + 48}" text-anchor="middle" font-size="12.8" font-weight="700" fill="#0f172a">Macro Pass Rate (%) across 6 Categories (Test n = 360)</text>

  <g transform="translate(42, ${pAB + 74})">
    <circle cx="6" cy="0" r="5.5" fill="#ffffff" stroke="#475569" stroke-width="2.2"/>
    <text x="18" y="4" font-size="11.2" fill="#334155">Layer 1 (Injection)</text>
    <circle cx="148" cy="0" r="5.8" fill="#1d4ed8"/>
    <text x="160" y="4" font-size="11.2" fill="#334155">Layer 2 (End-to-End, grey bar = 95% CI)</text>
    <line x1="406" y1="0" x2="432" y2="0" stroke="#d97706" stroke-width="2.4"/>
    <text x="440" y="4" font-size="11.2" fill="#b45309">Net gain (L2 &gt; L1)</text>
    <line x1="636" y1="0" x2="662" y2="0" stroke="#6366f1" stroke-width="2.4"/>
    <text x="670" y="4" font-size="11.2" fill="#4338ca">Net loss (L2 &lt; L1)</text>
  </g>

  <text x="910" y="${pAT - 18}" font-size="16" font-weight="700" fill="#1e293b">(B) Paired Template-Family Cluster Bootstrap Differences (Layer 2, 95% CI)</text>
  ${forestGrid.join('\n  ')}
  <rect x="${pBL}" y="${pBT}" width="${pBR - pBL}" height="${pBB - pBT}" fill="none" stroke="#334155" stroke-width="1.2"/>
  ${forestSvg.join('\n  ')}

  <text x="${((pBL + pBR) / 2).toFixed(1)}" y="${pBB + 48}" text-anchor="middle" font-size="12.8" font-weight="700" fill="#0f172a">Paired Difference A − B (percentage points, B = 2000)</text>
  <text x="910" y="${pBB + 74}" font-size="11.8" fill="#475569">★★ Both cluster-bootstrap 95% CI excludes 0 AND Holm-adjusted McNemar p &lt; 0.05   ·   ★ Holm-McNemar p &lt; 0.05 only   ·   Hollow dot = CI crosses 0.</text>
</svg>
`,
  };
}

function findHeadlessBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function rasterizeSvgToPng(browserExe, svgPath, pngPath, width, height) {
  const fileUrl = pathToFileURL(svgPath).href;
  execFileSync(
    browserExe,
    [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${width},${height}`,
      `--screenshot=${pngPath}`,
      fileUrl,
    ],
    { stdio: 'pipe', timeout: 30000 },
  );
}

async function main() {
  const l1Path = path.join(RESULTS_DIR, 'layer1_results.json');
  const l2Path = path.join(RESULTS_DIR, 'layer2_results.json');
  const statsPath = path.join(RESULTS_DIR, 'stats_summary.json');

  const l1Data = JSON.parse(fs.readFileSync(l1Path, 'utf8'));
  const testSplit = l1Data.splits?.test;
  if (!testSplit) throw new Error('test split not found in results/layer1_results.json');

  const outputs = [];

  // Figure 1: Layer 1
  const fig1 = renderPublicationSvg(testSplit.summaries, `Test Split, n=${testSplit.item_count}, 24 Isolated Families`);
  const fig1Svg = path.join(RESULTS_DIR, 'layer1_pareto_test.svg');
  fs.writeFileSync(fig1Svg, fig1.svg, 'utf8');
  outputs.push({ svg: fig1Svg, png: path.join(RESULTS_DIR, 'layer1_pareto_test.png'), w: fig1.width, h: fig1.height });
  console.log(`Wrote Fig 1 SVG (${testSplit.summaries.length} systems): ${fig1Svg}`);

  // Figure 2 & 3: Layer 2 + Translation Gap & Cluster Stats
  if (fs.existsSync(l2Path)) {
    const l2Data = JSON.parse(fs.readFileSync(l2Path, 'utf8'));
    const statsData = fs.existsSync(statsPath) ? JSON.parse(fs.readFileSync(statsPath, 'utf8')) : null;

    const fig2 = renderLayer2Svg(l2Data, statsData);
    const fig2Svg = path.join(RESULTS_DIR, 'layer2_pareto_test.svg');
    fs.writeFileSync(fig2Svg, fig2.svg, 'utf8');
    outputs.push({ svg: fig2Svg, png: path.join(RESULTS_DIR, 'layer2_pareto_test.png'), w: fig2.width, h: fig2.height });
    console.log(`Wrote Fig 2 SVG (${l2Data.summaries.length} systems): ${fig2Svg}`);

    const fig3 = renderGapAndStatsSvg(l2Data, statsData);
    const fig3Svg = path.join(RESULTS_DIR, 'layer1_vs_layer2_gap_test.svg');
    fs.writeFileSync(fig3Svg, fig3.svg, 'utf8');
    outputs.push({ svg: fig3Svg, png: path.join(RESULTS_DIR, 'layer1_vs_layer2_gap_test.png'), w: fig3.width, h: fig3.height });
    console.log(`Wrote Fig 3 SVG: ${fig3Svg}`);
  }

  if (process.env.MEMGUARD_RASTER === 'sharp') {
    const {default: sharp} = await import('sharp');
    for (const out of outputs) {
      await sharp(out.svg, {density:144}).resize(out.w*2, out.h*2).png().toFile(out.png);
      console.log('Rendered', out.png);
    }
    return;
  }
  const browserExe = findHeadlessBrowser();
  if (browserExe) {
    for (const out of outputs) {
      rasterizeSvgToPng(browserExe, out.svg, out.png, out.w, out.h);
      console.log(`Rasterized 2x PNG: ${out.png}`);
    }
  } else {
    console.warn('[render_charts] No headless Chrome/Edge found; skipped PNG rasterization.');
  }
}

main();
