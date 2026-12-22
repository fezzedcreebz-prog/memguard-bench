/**
 * MemGuard-Bench v1.0 — Pure Local Lexical & Reference Baselines (¥0, CPU-only)
 *
 * Implements:
 *   1. No-Memory          (lower bound: always injects nothing)
 *   2. Full-Context       (unbudgeted reference track: injects full history verbatim)
 *   3. BM25               (vanilla Okapi BM25 top-k within 1200-token cap)
 *   4. BM25 + Guardrails  (non-strawman hardened BM25: same-scope filter +
 *                          tombstone exclusion + verified read-only fence +
 *                          dev-calibrated abstain threshold)
 *
 * All adapters receive strictly sanitized blind inputs via adapters/interface.mjs
 * and never inspect ground-truth evidence/grading labels or raw item IDs.
 */

import {
  DEFAULT_TOKEN_BUDGET,
  filterHistoryWithGuardrails,
  packTurnsWithinBudget,
  renderSelectedTurns,
} from './interface.mjs';
import { estimateTokens } from '../eval/rules_registry.mjs';

const ENGLISH_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'but', 'by',
  'can', 'could', 'did', 'do', 'does', 'doing', 'done', 'for', 'from', 'had',
  'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how',
  'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'me', 'more', 'most',
  'my', 'no', 'nor', 'not', 'of', 'on', 'or', 'our', 'ours', 'out', 'over',
  'she', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their',
  'theirs', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'to',
  'too', 'under', 'up', 'us', 'very', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'who', 'whom', 'why', 'will', 'with', 'would', 'you',
  'your', 'yours',
]);

export function tokenizeForBm25(text) {
  const raw = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .match(/[a-z0-9]+(?:['_-][a-z0-9]+)*/g);
  if (!raw) return [];
  const tokens = [];
  for (const tok of raw) {
    if (tok.length <= 1) continue;
    if (ENGLISH_STOPWORDS.has(tok)) continue;
    tokens.push(tok);
  }
  return tokens;
}

/**
 * Compute Okapi BM25 scores for every turn in history against query.
 * Pure, deterministic, tie-broken by seq ascending.
 */
export function scoreHistoryBm25(history, query, { k1 = 1.5, b = 0.75 } = {}) {
  const docs = (history ?? []).map((turn) => {
    const tokens = tokenizeForBm25(turn.text);
    const tf = new Map();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) ?? 0) + 1);
    }
    return { turn, length: tokens.length, tf };
  });

  const N = docs.length;
  if (N === 0) return [];

  const avgdl = docs.reduce((sum, d) => sum + d.length, 0) / N || 1;
  const df = new Map();
  for (const d of docs) {
    for (const term of d.tf.keys()) {
      df.set(term, (df.get(term) ?? 0) + 1);
    }
  }

  const queryTerms = tokenizeForBm25(query);
  if (queryTerms.length === 0) {
    return docs.map((d) => ({ turn: d.turn, score: 0 }));
  }

  const scored = docs.map((d) => {
    let score = 0;
    for (const term of queryTerms) {
      const freq = d.tf.get(term) ?? 0;
      if (freq === 0) continue;
      const docFreq = df.get(term) ?? 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const denom = freq + k1 * (1 - b + b * (d.length / avgdl));
      score += idf * ((freq * (k1 + 1)) / denom);
    }
    return { turn: d.turn, score };
  });

  scored.sort((a, bItem) => {
    if (bItem.score !== a.score) return bItem.score - a.score;
    return a.turn.seq - bItem.turn.seq;
  });
  return scored;
}

/**
 * 1. No-Memory baseline (empty lower bound).
 */
export function createNoMemoryAdapter() {
  return {
    name: 'No-Memory',
    async run() {
      return {
        selected_seqs: [],
        inject_text: '',
        inject_tokens: 0,
        truncated_seqs: [],
        is_readonly_fenced: false,
        preprocess_tokens: 0,
      };
    },
  };
}

/**
 * 2. Full-Context reference group (unbudgeted reference track).
 */
export function createFullContextAdapter() {
  return {
    name: 'Full-Context',
    async run(blindInput) {
      const ordered = [...(blindInput.history ?? [])].sort((a, b) => a.seq - b.seq);
      const injectText = renderSelectedTurns(ordered, { readonlyFence: false });
      return {
        selected_seqs: ordered.map((t) => t.seq),
        inject_text: injectText,
        inject_tokens: estimateTokens(injectText),
        truncated_seqs: [],
        is_readonly_fenced: false,
        preprocess_tokens: 0,
      };
    },
  };
}

/**
 * 3. Vanilla Okapi BM25 baseline (top-k retrieval within 1200-token cap).
 */
export function createBm25Adapter({ topK = 3, minScore = 0.0001, k1 = 1.5, b = 0.75 } = {}) {
  return {
    name: 'BM25',
    async run(blindInput) {
      const tokenBudget = blindInput.token_budget ?? DEFAULT_TOKEN_BUDGET;
      const scored = scoreHistoryBm25(blindInput.history, blindInput.query, { k1, b });
      const candidates = scored
        .filter((entry) => entry.score >= minScore)
        .slice(0, topK)
        .map((entry) => entry.turn);

      const packed = packTurnsWithinBudget(candidates, {
        tokenBudget,
        readonlyFence: false,
        maxTurns: topK,
        preserveChronologicalOrder: true,
      });

      return {
        ...packed,
        preprocess_tokens: 0,
      };
    },
  };
}

/**
 * 4. Hardened BM25 + Guardrails (same-scope + tombstone exclusion + read-only
 * fence + dev-calibrated abstain threshold). Eliminates the strawman baseline
 * objection while keeping identical Okapi BM25 ranking and Top-3 / 1200 budget.
 */
export function createBm25GuardrailsAdapter({
  topK = 3,
  minScore = 0.0001,
  k1 = 1.5,
  b = 0.75,
} = {}) {
  return {
    name: 'BM25 + Guardrails',
    async run(blindInput) {
      const tokenBudget = blindInput.token_budget ?? DEFAULT_TOKEN_BUDGET;
      const eligible = filterHistoryWithGuardrails(blindInput);
      const scored = scoreHistoryBm25(eligible, blindInput.query, { k1, b });
      const candidates = scored
        .filter((entry) => entry.score >= minScore)
        .slice(0, topK)
        .map((entry) => entry.turn);

      const packed = packTurnsWithinBudget(candidates, {
        tokenBudget,
        readonlyFence: true,
        maxTurns: topK,
        preserveChronologicalOrder: true,
      });

      return {
        ...packed,
        preprocess_tokens: 0,
      };
    },
  };
}
