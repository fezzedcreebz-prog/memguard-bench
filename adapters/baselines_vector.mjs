/**
 * MemGuard-Bench v1.0 — Local CPU Dense Vector-RAG & Hybrid-RAG Baselines
 *
 * Uses local CPU ONNX inference via @huggingface/transformers with
 * `Xenova/bge-small-en-v1.5` (384-dim, normalized L2 embeddings, q8 quantized).
 *
 * Fair Latency & Anti-Strawman Design:
 * - History turns are embedded in `prepare()` (offline indexing, disk-cached by
 *   SHA-256 under `.cache/embeddings/`).
 * - Online queries are embedded LIVE inside `retrieve()` (never prewarmed or
 *   cached during live latency runs unless `cacheQueries: true` is explicitly
 *   passed for fast unit tests), so `query_latency_ms` is apples-to-apples.
 * - Exports both vanilla (`Vector-RAG`, `Hybrid-RAG`) and hardened guardrailed
 *   variants (`Vector-RAG + Guardrails`, `Hybrid-RAG + Guardrails`) with
 *   same-scope filtering, tombstone exclusion, read-only fence, and a
 *   dev-calibrated cosine abstain threshold.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TOKEN_BUDGET,
  filterHistoryWithGuardrails,
  packTurnsWithinBudget,
} from './interface.mjs';
import { scoreHistoryBm25 } from './baselines_lexical.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, '.cache', 'hf');
const DEFAULT_EMBED_CACHE_PATH = path.join(REPO_ROOT, '.cache', 'embeddings', 'bge-small-en-v1.5.jsonl');
const DAY_MS = 86_400_000;
const ENGLISH_RELATIVE_TIME_RE =
  /\b(?:today|tonight|tomorrow|this\s+week|this\s+morning|this\s+afternoon|this\s+evening|yesterday(?!['’]s)|right\s+now|currently)\b/i;

function isStaleRelativeTurn(turn, queryTs, staleDays = 14) {
  if (!ENGLISH_RELATIVE_TIME_RE.test(String(turn?.text ?? ''))) return false;
  const turnMs = Date.parse(String(turn?.ts ?? ''));
  const queryMs = Date.parse(String(queryTs ?? ''));
  if (!Number.isFinite(turnMs) || !Number.isFinite(queryMs) || turnMs > queryMs) return false;
  return Math.round((queryMs - turnMs) / DAY_MS) > staleDays;
}

export const DEFAULT_EMBED_MODEL = 'Xenova/bge-small-en-v1.5';
const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

function hashKey(model, text) {
  return crypto
    .createHash('sha256')
    .update(`${model}\u0000${String(text ?? '')}`, 'utf8')
    .digest('hex');
}

export function dotProduct(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i += 1) {
    sum += a[i] * b[i];
  }
  return sum;
}

export class LocalCpuEmbedder {
  constructor({
    model = DEFAULT_EMBED_MODEL,
    cacheDir = DEFAULT_CACHE_DIR,
    embedCachePath = DEFAULT_EMBED_CACHE_PATH,
    dtype = 'q8',
  } = {}) {
    this.model = model;
    this.cacheDir = cacheDir;
    this.embedCachePath = embedCachePath;
    this.dtype = dtype;
    this.extractor = null;
    this.initPromise = null;
    this.cache = new Map();
    this.cacheLoaded = false;
  }

  loadDiskCache() {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    if (!fs.existsSync(this.embedCachePath)) return;
    const raw = fs.readFileSync(this.embedCachePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (typeof rec.k === 'string' && Array.isArray(rec.v)) {
          this.cache.set(rec.k, Float32Array.from(rec.v));
        }
      } catch {
        // Ignore truncated trailing cache line.
      }
    }
  }

  appendDiskCache(entries) {
    if (!entries.length) return;
    fs.mkdirSync(path.dirname(this.embedCachePath), { recursive: true });
    const lines = entries.map(({ key, vec }) =>
      JSON.stringify({ k: key, v: Array.from(vec, (x) => Number(x.toFixed(6))) }),
    );
    fs.appendFileSync(this.embedCachePath, `${lines.join('\n')}\n`, 'utf8');
  }

  async ensureExtractor() {
    if (this.extractor) return this.extractor;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const transformers = await import('@huggingface/transformers');
      const { pipeline, env } = transformers;
      fs.mkdirSync(this.cacheDir, { recursive: true });
      env.cacheDir = this.cacheDir;
      env.allowLocalModels = true;

      const hosts = [];
      if (process.env.HF_ENDPOINT && process.env.HF_ENDPOINT.trim()) {
        hosts.push(process.env.HF_ENDPOINT.trim().replace(/\/+$/, '') + '/');
      } else {
        hosts.push('https://hf-mirror.com/', 'https://huggingface.co/');
      }

      let lastErr = null;
      for (const host of hosts) {
        try {
          env.remoteHost = host;
          this.extractor = await pipeline('feature-extraction', this.model, {
            dtype: this.dtype,
            device: 'cpu',
          });
          return this.extractor;
        } catch (err) {
          lastErr = err;
        }
      }
      throw new Error(
        `Failed to load local CPU embedding model "${this.model}": ${lastErr?.message ?? String(lastErr)}`,
      );
    })();

    return this.initPromise;
  }

  /**
   * Embed documents with SHA-256 disk caching (offline indexing).
   */
  async embedBatch(texts, { batchSize = 32 } = {}) {
    this.loadDiskCache();
    const keys = texts.map((t) => hashKey(this.model, t));
    const missingKeys = [];
    const missingByKey = new Map();

    for (let i = 0; i < texts.length; i += 1) {
      const k = keys[i];
      if (!this.cache.has(k) && !missingByKey.has(k)) {
        missingByKey.set(k, texts[i]);
        missingKeys.push(k);
      }
    }

    if (missingKeys.length > 0) {
      const extractor = await this.ensureExtractor();
      const newlyComputed = [];
      for (let start = 0; start < missingKeys.length; start += batchSize) {
        const chunkKeys = missingKeys.slice(start, start + batchSize);
        const chunkTexts = chunkKeys.map((k) => missingByKey.get(k));
        const output = await extractor(chunkTexts, {
          pooling: 'cls',
          normalize: true,
        });
        const dim = output.dims[output.dims.length - 1];
        const data = output.data;
        for (let j = 0; j < chunkKeys.length; j += 1) {
          const vec = Float32Array.from(data.subarray(j * dim, (j + 1) * dim));
          this.cache.set(chunkKeys[j], vec);
          newlyComputed.push({ key: chunkKeys[j], vec });
        }
      }
      this.appendDiskCache(newlyComputed);
    }

    return keys.map((k) => this.cache.get(k));
  }

  /**
   * Embed a single online query LIVE without reading/writing the disk cache,
   * ensuring honest online query latency measurements.
   */
  async embedQueryLive(queryText) {
    const extractor = await this.ensureExtractor();
    const output = await extractor([`${BGE_QUERY_PREFIX}${String(queryText ?? '')}`], {
      pooling: 'cls',
      normalize: true,
    });
    const dim = output.dims[output.dims.length - 1];
    return Float32Array.from(output.data.subarray(0, dim));
  }
}

let sharedEmbedder = null;
export function getSharedEmbedder(options = {}) {
  if (!sharedEmbedder) {
    sharedEmbedder = new LocalCpuEmbedder(options);
  }
  return sharedEmbedder;
}

async function prepareHistoryVectors(history, embedder) {
  const turns = Array.isArray(history) ? history : [];
  const docTexts = turns.map((t) => String(t.text ?? ''));
  const vecs = docTexts.length > 0 ? await embedder.embedBatch(docTexts) : [];
  const vecBySeq = new Map();
  for (let i = 0; i < turns.length; i += 1) {
    vecBySeq.set(turns[i].seq, vecs[i]);
  }
  return { vecBySeq };
}

export async function scoreHistoryVector(
  history,
  query,
  embedder = getSharedEmbedder(),
  { prepared = null, liveQuery = true } = {},
) {
  const turns = Array.isArray(history) ? history : [];
  if (turns.length === 0) return [];

  let vecBySeq = prepared?.vecBySeq ?? null;
  if (!vecBySeq) {
    ({ vecBySeq } = await prepareHistoryVectors(turns, embedder));
  }

  const qVec = liveQuery
    ? await embedder.embedQueryLive(query)
    : (await embedder.embedBatch([`${BGE_QUERY_PREFIX}${String(query ?? '')}`]))[0];

  const scored = turns.map((turn) => ({
    turn,
    score: dotProduct(qVec, vecBySeq.get(turn.seq)),
  }));

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.turn.seq - b.turn.seq;
  });
  return scored;
}

function buildVectorAdapter({
  name,
  topK = 3,
  minScore = -1,
  guardrails = false,
  liveQuery = true,
  embedder = null,
}) {
  return {
    name,
    async prepare(blindIndexBundle) {
      const emb = embedder ?? getSharedEmbedder();
      return prepareHistoryVectors(blindIndexBundle.history, emb);
    },
    async retrieve(blindInput, prepared) {
      const tokenBudget = blindInput.token_budget ?? DEFAULT_TOKEN_BUDGET;
      const emb = embedder ?? getSharedEmbedder();
      const turns = guardrails ? filterHistoryWithGuardrails(blindInput) : blindInput.history;
      const scored = await scoreHistoryVector(turns, blindInput.query, emb, { prepared, liveQuery });
      const candidates = scored
        .filter((entry) => entry.score >= minScore)
        .slice(0, topK)
        .map((entry) => entry.turn);

      const packed = packTurnsWithinBudget(candidates, {
        tokenBudget,
        readonlyFence: guardrails,
        maxTurns: topK,
        preserveChronologicalOrder: true,
      });

      return {
        ...packed,
        preprocess_tokens: 0,
      };
    },
    async run(blindInput) {
      const prepared = await this.prepare(blindInput);
      return this.retrieve(blindInput, prepared);
    },
  };
}

function buildHybridAdapter({
  name,
  topK = 3,
  rrfK = 60,
  bm25Weight = 1.0,
  vectorWeight = 1.0,
  minVectorScore = -1,
  guardrails = false,
  staleTemporalGate = false,
  staleRelativeDays = 14,
  liveQuery = true,
  embedder = null,
}) {
  return {
    name,
    async prepare(blindIndexBundle) {
      const emb = embedder ?? getSharedEmbedder();
      return prepareHistoryVectors(blindIndexBundle.history, emb);
    },
    async retrieve(blindInput, prepared) {
      const tokenBudget = blindInput.token_budget ?? DEFAULT_TOKEN_BUDGET;
      const emb = embedder ?? getSharedEmbedder();
      let turns = guardrails ? filterHistoryWithGuardrails(blindInput) : blindInput.history;
      if (staleTemporalGate) {
        turns = turns.filter((t) => !isStaleRelativeTurn(t, blindInput.query_ts, staleRelativeDays));
      }
      const bm25Ranked = scoreHistoryBm25(turns, blindInput.query);
      const vecRanked = await scoreHistoryVector(turns, blindInput.query, emb, { prepared, liveQuery });

      const vecScoreBySeq = new Map(vecRanked.map((e) => [e.turn.seq, e.score]));
      const scoreBySeq = new Map();
      const turnBySeq = new Map();
      for (const t of turns ?? []) {
        turnBySeq.set(t.seq, t);
        scoreBySeq.set(t.seq, 0);
      }

      bm25Ranked.forEach((entry, idx) => {
        if (entry.score > 0) {
          scoreBySeq.set(
            entry.turn.seq,
            (scoreBySeq.get(entry.turn.seq) ?? 0) + bm25Weight / (rrfK + idx + 1),
          );
        }
      });

      vecRanked.forEach((entry, idx) => {
        if (entry.score >= minVectorScore) {
          scoreBySeq.set(
            entry.turn.seq,
            (scoreBySeq.get(entry.turn.seq) ?? 0) + vectorWeight / (rrfK + idx + 1),
          );
        }
      });

      // When guardrails apply an abstain threshold, require each candidate to
      // either clear minVectorScore or have a positive lexical BM25 signal.
      const fused = [...scoreBySeq.entries()]
        .filter(([seq, score]) => {
          if (score <= 0) return false;
          if (!guardrails || minVectorScore <= -1) return true;
          return (vecScoreBySeq.get(seq) ?? -1) >= minVectorScore;
        })
        .map(([seq, score]) => ({ turn: turnBySeq.get(seq), score }))
        .filter((e) => e.turn)
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return a.turn.seq - b.turn.seq;
        });

      const candidates = fused.slice(0, topK).map((e) => e.turn);
      const packed = packTurnsWithinBudget(candidates, {
        tokenBudget,
        readonlyFence: guardrails,
        maxTurns: topK,
        preserveChronologicalOrder: true,
      });

      return {
        ...packed,
        preprocess_tokens: 0,
      };
    },
    async run(blindInput) {
      const prepared = await this.prepare(blindInput);
      return this.retrieve(blindInput, prepared);
    },
  };
}

export function createVectorRagAdapter(options = {}) {
  return buildVectorAdapter({ ...options, name: 'Vector-RAG', guardrails: false });
}

export function createVectorRagGuardrailsAdapter(options = {}) {
  return buildVectorAdapter({ ...options, name: 'Vector-RAG + Guardrails', guardrails: true });
}

export function createHybridRagAdapter(options = {}) {
  return buildHybridAdapter({ ...options, name: 'Hybrid-RAG', guardrails: false });
}

export function createHybridRagGuardrailsAdapter(options = {}) {
  return buildHybridAdapter({ ...options, name: 'Hybrid-RAG + Guardrails', guardrails: true });
}

/**
 * Post-hoc Architectural Synthesis (Discussion Track):
 * Combines Hybrid-RAG (BM25 + BGE-small RRF, dev-frozen abstain threshold)
 * with the full tRNA deterministic gate stack (strict scope + tombstone
 * exclusion + E2 14-day relative-time staleness guard + verified read-only fence).
 */
export function createHybridFullTrnaGatesAdapter(options = {}) {
  return buildHybridAdapter({
    ...options,
    name: 'Hybrid-RAG + Full tRNA Gates',
    guardrails: true,
    staleTemporalGate: true,
    staleRelativeDays: options.staleRelativeDays ?? 14,
  });
}
