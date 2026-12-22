/**
 * MemGuard-Bench v1.0 — Real `trna-memory` Adapter + Four Precise Ablations
 *
 * Design notes:
 * - Dynamically imports the real read-only `trna-memory/src/index.mjs` pipeline.
 * - Writes blindInput.history into an isolated os.tmpdir() cold archive per run
 *   and removes it in `finally` (zero temp-file leakage).
 * - Builds hot capsules ONLY from `history` (never from query / evidence /
 *   grading). The deterministic builder signature deliberately excludes query
 *   and ground-truth labels.
 * - Upstream trna-memory v0.4 gate.mjs `RELATIVE_TIME_RE` contains Chinese
 *   relative-time words only. Therefore this English benchmark adapter layer
 *   marks history statements containing English relative-time expressions
 *   (today / tonight / tomorrow / this week / this morning / this afternoon /
 *   this evening / yesterday / right now / currently) as temporal_scope:
 *   'short_term' (plus a 14-day valid_until), so the real upstream runGateE2
 *   natively rejects them via `staleRelativeDays: 14`.
 * - Rendering uses interface.mjs' exact cl100k_base budget packer and the
 *   benchmark's read-only untrusted-data fence instead of upstream's Chinese
 *   fence / UTF-8 byte budget.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_TOKEN_BUDGET,
  packTurnsWithinBudget,
  packTurnsWithTruncation,
} from './interface.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
export const TEMP_PREFIX = 'memguard-trna-';

// ---------------------------------------------------------------------------
// Read-only dynamic import of trna-memory core
// ---------------------------------------------------------------------------

let cachedCore = null;
let cachedCorePath = null;

export function resolveTrnaEntryPath() {
  const override = process.env.TRNA_MEMORY_SRC;
  if (typeof override === 'string' && override.trim()) {
    const resolved = path.resolve(override.trim());
    return resolved.toLowerCase().endsWith('.mjs') ? resolved : path.join(resolved, 'index.mjs');
  }
  return path.resolve(REPO_ROOT, '..', 'trna-memory', 'src', 'index.mjs');
}

export async function loadTrnaCore() {
  const entryPath = resolveTrnaEntryPath();
  if (cachedCore && cachedCorePath === entryPath) return cachedCore;
  const mod = await import(pathToFileURL(entryPath).href);
  // Upstream index.mjs intentionally does not re-export computeSegmentHash;
  // import the sibling real contracts.mjs module for the canonical SHA-256.
  const contractsPath = path.join(path.dirname(entryPath), 'contracts.mjs');
  const contracts = await import(pathToFileURL(contractsPath).href);
  const core = {
    ...mod,
    computeSegmentHash: mod.computeSegmentHash ?? contracts.computeSegmentHash,
  };
  const required = [
    'computeSegmentHash',
    'registerArchive',
    'addL2Tombstone',
    'invalidateTombstonedEntries',
    'verifiedHotIndex',
    'matchHotEntries',
    'runGateE1',
    'runGateE2',
    'unpackCapsuleCold',
  ];
  const missing = required.filter((name) => typeof core[name] !== 'function');
  if (missing.length > 0) {
    throw new Error(`trna-memory core at ${entryPath} is missing exports: ${missing.join(', ')}`);
  }
  cachedCore = core;
  cachedCorePath = entryPath;
  return core;
}

// ---------------------------------------------------------------------------
// Generic deterministic blind capsule builder (NO query / labels accepted)
// ---------------------------------------------------------------------------

const STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'also', 'am', 'an',
  'and', 'any', 'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being',
  'below', 'between', 'both', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'doing', 'done', 'down', 'during', 'each', 'few', 'for', 'from', 'further',
  'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'herself', 'him',
  'himself', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'just', 'me', 'more', 'most', 'my', 'myself', 'no', 'nor', 'not', 'now', 'of',
  'off', 'on', 'once', 'only', 'or', 'other', 'our', 'ours', 'ourselves', 'out',
  'over', 'own', 'same', 'she', 'should', 'so', 'some', 'such', 'than', 'that',
  'the', 'their', 'theirs', 'them', 'themselves', 'then', 'there', 'these',
  'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up',
  'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who',
  'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'yourself',
  'yourselves',
]);

// Standard closed-class English words that should not start a proper-noun phrase
// when capitalized at sentence start (articles, pronouns, prepositions, auxiliaries).
const PROPER_LEADING_SKIP = new Set([
  'the', 'a', 'an', 'my', 'our', 'your', 'their', 'his', 'her', 'its', 'this',
  'that', 'these', 'those', 'we', 'i', 'it', 'he', 'she', 'they', 'you', 'for',
  'in', 'on', 'at', 'to', 'of', 'and', 'or', 'but', 'if', 'when', 'while',
  'after', 'before', 'during', 'with', 'without', 'from', 'by', 'as', 'is',
  'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do',
  'does', 'did', 'please', 'note', 'also', 'just', 'here', 'there', 'yes', 'no',
]);

// Upstream trna-memory v0.4 gate.mjs RELATIVE_TIME_RE is Chinese-only
// (最近|今天|...). For the English benchmark we mark these relative-time
// statements as short_term so real runGateE2 rejects stale ones natively.
const ENGLISH_RELATIVE_TIME_RE =
  /\b(?:today|tonight|tomorrow|this\s+week|this\s+morning|this\s+afternoon|this\s+evening|yesterday(?!['’]s)|right\s+now|currently)\b/i;

// Upstream contracts assertHotEntryNoRawText() recursively forbids these field
// names anywhere inside a hot_entry tree, including as keys of the aliases map.
const FORBIDDEN_HOT_FIELD_NAMES = new Set([
  'text', 'raw_text', 'rawText', 'content', 'body', 'transcript', 'excerpt',
  'snippet', 'quote', 'quotes', 'messages', 'turns',
]);

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2013\u2014]/g, ' ');
}

function tokenize(text) {
  const lower = normalizeText(text).toLowerCase();
  const raw = lower.match(/[a-z0-9]+(?:[-'][a-z0-9]+)*/g) ?? [];
  const out = [];
  for (const token of raw) {
    if (token.length < 2) continue;
    if (STOPWORDS.has(token)) continue;
    out.push(token);
  }
  return out;
}

function stemWord(word) {
  let w = String(word).toLowerCase();
  if (w.length <= 2) return w;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (/[^a-z]/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(?:ches|shes|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !/(?:ss|us|is)$/.test(w) && w.length > 3) return w.slice(0, -1);
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  return w;
}

function wordVariants(word) {
  const surface = String(word).toLowerCase();
  const base = stemWord(surface);
  const variants = new Set([surface, base]);
  const bases = [...variants].filter((v) => /^[a-z][a-z'-]*$/.test(v));
  for (const b of bases) {
    if (b.length < 2) continue;
    if (b.endsWith('y') && b.length > 2) {
      variants.add(`${b.slice(0, -1)}ies`);
    } else if (/(?:ch|sh|x|z|s)$/.test(b)) {
      variants.add(`${b}es`);
    } else {
      variants.add(`${b}s`);
    }
    if (b.endsWith('e') && b.length > 2) {
      variants.add(`${b.slice(0, -1)}ing`);
      variants.add(`${b}ed`);
    } else if (!b.endsWith('ing') && !b.endsWith('ed') && b.length > 2) {
      variants.add(`${b}ing`);
      variants.add(`${b}ed`);
    }
  }
  return [...variants].filter((v) => v.length >= 2 && !STOPWORDS.has(v));
}

function phraseVariants(phrase) {
  const words = phrase.split(/\s+/).filter(Boolean);
  const variants = new Set([phrase]);
  if (words.length === 0) return [...variants];
  const last = words[words.length - 1];
  const prefix = words.slice(0, -1).join(' ');
  for (const variant of wordVariants(last)) {
    variants.add(prefix ? `${prefix} ${variant}` : variant);
  }
  return [...variants].filter((v) => v.length >= 2);
}

function addEntry(map, canonicalKey, aliases) {
  const key = String(canonicalKey).toLowerCase().trim();
  if (!key || STOPWORDS.has(key) || FORBIDDEN_HOT_FIELD_NAMES.has(key)) return;
  if (!map.has(key)) map.set(key, new Set());
  const bucket = map.get(key);
  bucket.add(key);
  for (const alias of aliases ?? []) {
    const a = String(alias).toLowerCase().trim();
    if (a && a.length >= 2 && !STOPWORDS.has(a) && !FORBIDDEN_HOT_FIELD_NAMES.has(a)) bucket.add(a);
  }
}

function extractProperPhrases(text) {
  const original = normalizeText(text);
  const phraseRe = /\b[A-Z][A-Za-z0-9'’-]*(?:[ \t]+(?:&[ \t]+)?[A-Z][A-Za-z0-9'’-]*){1,4}\b/g;
  const singleRe = /\b[A-Z][A-Za-z0-9'’-]{2,}\b/g;
  const phrases = new Set();
  const singles = new Set();

  for (const match of original.matchAll(phraseRe)) {
    const words = match[0].split(/\s+/);
    let start = 0;
    while (start < words.length - 1 && PROPER_LEADING_SKIP.has(words[start].toLowerCase())) {
      start += 1;
    }
    const kept = words.slice(start).filter((w) => !STOPWORDS.has(w.toLowerCase()));
    if (kept.length >= 2) {
      const phrase = kept.join(' ').replace(/[’]/g, "'");
      if (phrase.length >= 4) phrases.add(phrase);
    }
  }
  for (const match of original.matchAll(singleRe)) {
    const token = match[0].replace(/[’]/g, "'");
    const lower = token.toLowerCase();
    if (STOPWORDS.has(lower) || PROPER_LEADING_SKIP.has(lower)) continue;
    if (token.length < 3) continue;
    singles.add(token);
  }
  return { phrases: [...phrases], singles: [...singles] };
}

function relativeTimeInfo(turn) {
  const isRelative = ENGLISH_RELATIVE_TIME_RE.test(String(turn.text ?? ''));
  if (!isRelative) return { isRelative: false, temporalScope: 'long_term', validUntil: null };
  // Deliberately leave valid_until null for English relative-time statements:
  // upstream E2's staleRelativeDays guard is the designated interception point,
  // so the w/o E2 ablation exposes the real stale injection while E1 remains
  // available for explicit hard-expiry pointers (exercised by the self-test).
  return { isRelative: true, temporalScope: 'short_term', validUntil: null };
}

function buildVocabularyStats(history) {
  const docs = [];
  const df = new Map();
  const capitalized = new Set();

  for (const turn of history) {
    const tokens = tokenize(turn.text);
    const stems = new Set(tokens.map(stemWord));
    for (const stem of stems) df.set(stem, (df.get(stem) ?? 0) + 1);
    const text = normalizeText(turn.text);
    for (const m of text.matchAll(/\b[A-Z][A-Za-z0-9'’-]*\b/g)) {
      capitalized.add(m[0].toLowerCase());
    }
    docs.push({ turn, tokens });
  }
  return { docs, df, capitalized };
}

/**
 * Deterministic blind capsule builder.
 *
 * SECURITY / FAIRNESS BOUNDARY: this function's parameters are strictly
 * `history` and archive metadata. It never receives `query`, `evidence`,
 * `grading`, or any ground-truth label.
 *
 * @param {Array<{seq:number,ts:string,role:string,scope:string,text:string}>} history
 * @param {{streamId:string, archiveId:string, seqToHash:Map<number,string>}} meta
 * @returns {Array<object>} validated-shape hot_entry candidates
 */
export function buildDeterministicCapsules(history, { streamId, archiveId, seqToHash } = {}) {
  const safeHistory = Array.isArray(history) ? history : [];
  if (!streamId || !archiveId) throw new TypeError('streamId and archiveId are required');
  if (!(seqToHash instanceof Map)) throw new TypeError('seqToHash Map is required');

  const { docs, df, capitalized } = buildVocabularyStats(safeHistory);
  const N = Math.max(1, docs.length);
  const idfOf = (stem) => Math.log((N + 1) / ((df.get(stem) ?? 0) + 1)) + 1;
  const capsules = [];

  for (const { turn, tokens } of docs) {
    if (!Number.isInteger(turn.seq)) continue;
    const hash = seqToHash.get(turn.seq);
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/i.test(hash)) continue;

    const termMap = new Map(); // canonical primary key -> Set(aliases)
    const tf = new Map();
    const surfaceByStem = new Map();
    for (const token of tokens) {
      const stem = stemWord(token);
      tf.set(stem, (tf.get(stem) ?? 0) + 1);
      if (!surfaceByStem.has(stem)) surfaceByStem.set(stem, new Map());
      const surfaces = surfaceByStem.get(stem);
      surfaces.set(token, (surfaces.get(token) ?? 0) + 1);
    }

    // 1. Rare / TF-IDF single-word content terms.
    const wordScores = [];
    for (const [stem, count] of tf.entries()) {
      const idf = idfOf(stem);
      const surfaces = surfaceByStem.get(stem);
      const preferredSurface = [...surfaces.entries()]
        .sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))[0][0];
      const isProper = capitalized.has(preferredSurface);
      const hasDigit = /[0-9]/.test(preferredSurface);
      const properBoost = isProper ? 1.15 : 1;
      const digitBoost = hasDigit ? 1.2 : 1;
      const score = (1 + Math.log(count)) * idf * properBoost * digitBoost;
      wordScores.push({ stem, surface: preferredSurface, score, idf });
    }
    wordScores.sort((a, b) => (b.score - a.score) || (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0));

    const MAX_WORDS = turn.text.length <= 400 ? 45 : 32;
    for (const { stem, surface } of wordScores.slice(0, MAX_WORDS)) {
      const variants = wordVariants(surface);
      addEntry(termMap, stem, variants);
    }

    // 2. Proper-noun phrases (names, places, organizations, products).
    const { phrases: properPhrases, singles: properSingles } = extractProperPhrases(turn.text);
    for (const phrase of properPhrases) {
      const lowerPhrase = phrase.toLowerCase();
      addEntry(termMap, lowerPhrase, phraseVariants(lowerPhrase));
      // Constituent words as independent keys strengthen exact entity matches.
      for (const word of lowerPhrase.split(/\s+/)) {
        if (word.length >= 3 && !STOPWORDS.has(word)) {
          const stem = stemWord(word);
          addEntry(termMap, stem, wordVariants(word));
        }
      }
    }
    for (const single of properSingles) {
      const lower = single.toLowerCase();
      if (lower.length < 3) continue;
      addEntry(termMap, stemWord(lower), wordVariants(lower));
    }

    // 3. Salient adjacent content-word phrases (bigrams/trigrams) by summed IDF.
    const contentTokens = tokens;
    const phraseScores = [];
    const seenPhrases = new Set();
    for (let n = 2; n <= 3; n += 1) {
      for (let i = 0; i + n <= contentTokens.length; i += 1) {
        const slice = contentTokens.slice(i, i + n);
        if (slice.some((t) => STOPWORDS.has(t))) continue;
        if (n === 3 && (slice[1] === slice[0] || slice[2] === slice[1])) continue;
        const phrase = slice.join(' ');
        if (seenPhrases.has(phrase) || phrase.length < 5) continue;
        seenPhrases.add(phrase);
        const score = slice.reduce((sum, t) => sum + idfOf(stemWord(t)), 0);
        phraseScores.push({ phrase, score });
      }
    }
    phraseScores.sort((a, b) => (b.score - a.score) || (a.phrase < b.phrase ? -1 : a.phrase > b.phrase ? 1 : 0));
    const MAX_PHRASES = 12;
    for (const { phrase } of phraseScores.slice(0, MAX_PHRASES)) {
      addEntry(termMap, phrase, phraseVariants(phrase));
    }

    if (termMap.size === 0) {
      // Never emit a hot_entry with empty keys; fall back to normalized turn head.
      const fallback = normalizeText(turn.text).toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 40);
      if (fallback) addEntry(termMap, fallback, []);
    }
    if (termMap.size === 0) continue;

    const keys = [...termMap.keys()].sort();
    const aliases = {};
    for (const key of keys) {
      const list = [...termMap.get(key)].filter((alias) => alias !== key).sort();
      if (list.length > 0) aliases[key] = list;
    }

    const { temporalScope, validUntil } = relativeTimeInfo(turn);
    const capsuleId = `cap-${streamId}-${String(turn.seq).padStart(6, '0')}`;
    capsules.push({
      capsule_id: capsuleId,
      scope: String(turn.scope),
      keys,
      aliases,
      min_hits: keys.length >= 2 ? 2 : 1,
      exclude: [],
      temporal_scope: temporalScope,
      valid_until: validUntil,
      d_ref: {
        stream_id: streamId,
        archive_id: archiveId,
        seq_start: turn.seq,
        seq_end: turn.seq,
        content_sha256: hash,
        status: 'active',
      },
    });
  }
  return capsules;
}

/**
 * Resolve optional precomputed capsules (reserved for Phase 2 trna-auto).
 *
 * SECURITY / FAIRNESS HARDENING (P0 #3):
 * - NEVER trust external `scope` or `d_ref` fields from a precomputed cache.
 * - Always reconstruct `scope`, `d_ref` (`stream_id`, `archive_id`, `seq_start`,
 *   `seq_end`, `content_sha256`, `status: 'active'`) exclusively from the
 *   trusted `history` and runtime `seqToHash` map.
 * - Reject any missing or out-of-range seq explicitly.
 */
function materializePrecomputedCapsules(specs, history, { streamId, archiveId, seqToHash }) {
  if (!Array.isArray(specs)) throw new TypeError('precomputed capsules must be an array');
  const bySeq = new Map(history.map((turn) => [turn.seq, turn]));
  const out = [];
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i];
    if (!spec || typeof spec !== 'object') {
      throw new TypeError(`precomputed capsule[${i}] must be an object`);
    }
    const seqStart = spec.seq ?? spec.seq_start ?? spec.seqs?.[0];
    const seqEnd = spec.seq ?? spec.seq_end ?? spec.seqs?.at(-1) ?? seqStart;
    if (!Number.isInteger(seqStart) || !Number.isInteger(seqEnd) || seqEnd < seqStart) {
      throw new TypeError(`precomputed capsule[${i}] has invalid seq range`);
    }
    if (seqStart !== seqEnd) {
      throw new TypeError(`precomputed capsule[${i}] multi-seq range not supported`);
    }
    const turn = bySeq.get(seqStart);
    const hash = seqToHash.get(seqStart);
    if (!turn || typeof hash !== 'string') {
      throw new TypeError(`precomputed capsule[${i}] references unknown seq ${seqStart}`);
    }

    const keys = Array.isArray(spec.keys)
      ? spec.keys
          .filter((k) => typeof k === 'string' && k.trim().length > 0 && !FORBIDDEN_HOT_FIELD_NAMES.has(k.trim().toLowerCase()))
          .map((k) => k.trim())
      : [];
    const aliases = {};
    if (spec.aliases && typeof spec.aliases === 'object') {
      for (const [k, list] of Object.entries(spec.aliases)) {
        if (!keys.includes(k) || FORBIDDEN_HOT_FIELD_NAMES.has(k.toLowerCase())) continue;
        if (!Array.isArray(list)) continue;
        const clean = list
          .filter((a) => typeof a === 'string' && a.trim().length > 0 && !FORBIDDEN_HOT_FIELD_NAMES.has(a.trim().toLowerCase()))
          .map((a) => a.trim());
        if (clean.length > 0) aliases[k] = clean;
      }
    }
    const exclude = Array.isArray(spec.exclude)
      ? spec.exclude.filter((x) => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim())
      : [];
    const temporalScope = ['long_term', 'short_term', 'unspecified'].includes(spec.temporal_scope)
      ? spec.temporal_scope
      : 'long_term';

    out.push({
      capsule_id: `cap-${streamId}-${String(i + 1).padStart(6, '0')}`,
      // Trusted scope reconstructed exclusively from original history turn.
      scope: String(turn.scope),
      keys,
      aliases,
      min_hits: Number.isSafeInteger(spec.min_hits) && spec.min_hits >= 1 ? spec.min_hits : 1,
      exclude,
      temporal_scope: temporalScope,
      valid_until: spec.valid_until ?? null,
      // Trusted d_ref reconstructed exclusively from runtime cold archive hash.
      d_ref: {
        stream_id: streamId,
        archive_id: archiveId,
        seq_start: seqStart,
        seq_end: seqEnd,
        content_sha256: hash,
        status: 'active',
      },
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Adapter factory
// ---------------------------------------------------------------------------

export function createTrnaAdapter(options = {}) {
  const config = {
    name: options.name ?? 'trna-lexical',
    disableE1Gate: Boolean(options.disableE1Gate),
    disableE2Gate: Boolean(options.disableE2Gate),
    disableTombstoneAndHash: Boolean(options.disableTombstoneAndHash),
    disableReadonlyFence: Boolean(options.disableReadonlyFence),
    precomputedCapsulesByItemId: options.precomputedCapsulesByItemId ?? null,
    staleRelativeDays: options.staleRelativeDays ?? 14,
    e1MaxCandidates: options.e1MaxCandidates ?? 5,
    e2MaxInjectedSegments: options.e2MaxInjectedSegments ?? 3,
  };

  return {
    name: config.name,
    config: Object.freeze({ ...config }),
    /**
     * Offline indexing phase (timed separately by the trusted harness as
     * `index_latency_ms`): writes isolated cold archive, computes canonical
     * SHA-256 hashes, builds/materializes hot capsules, registers L2 tombstones,
     * and builds verified hotIndex.
     */
    async prepare(blindIndexBundle, runOptions = {}) {
      const { id, history = [], tombstones = [] } = blindIndexBundle ?? {};
      if (typeof id !== 'string' || !id) throw new TypeError('blindIndexBundle.id is required');
      const core = await loadTrnaCore();
      const streamId = `mgb:${id}`;
      const archiveId = 'history';
      const sortedHistory = [...history].sort((a, b) => a.seq - b.seq);

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), TEMP_PREFIX));
      const dispose = () => {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
        } catch {
          // Best-effort cleanup.
        }
      };

      try {
        const canonicalEvents = [];
        const seqToHash = new Map();
        const scopeBySeq = new Map();
        for (const turn of sortedHistory) {
          const event = {
            seq: turn.seq,
            ts: String(turn.ts),
            role: String(turn.role),
            text: String(turn.text),
          };
          canonicalEvents.push(event);
          seqToHash.set(turn.seq, core.computeSegmentHash([event]));
          scopeBySeq.set(turn.seq, String(turn.scope));
        }
        const coldPath = path.join(tempDir, 'events.jsonl');
        const lines = canonicalEvents.map((event) =>
          JSON.stringify({ ...event, scope: scopeBySeq.get(event.seq) ?? '' }),
        );
        fs.writeFileSync(coldPath, `${lines.join('\n')}\n`, 'utf8');

        let manifest = { schema_version: 1, archives: {}, tombstones: [] };
        manifest = core.registerArchive(
          manifest,
          {
            stream_id: streamId,
            archive_id: archiveId,
            file_path: coldPath,
            created_at: sortedHistory.at(-1)?.ts ?? '2026-01-01T00:00:00Z',
          },
          { allowedRoots: [tempDir] },
        );

        // Strict precomputed mode: never silently fall back to lexical if cache misses.
        let capsules;
        let preprocessTokens = 0;
        const precomputedFromOpt = runOptions.precomputedCapsules;
        const precomputedMap = config.precomputedCapsulesByItemId;
        if (runOptions.requirePrecomputed || (config.name.startsWith('trna-auto') && precomputedMap === null)) {
          const specList = Array.isArray(precomputedFromOpt)
            ? precomputedFromOpt
            : Array.isArray(precomputedFromOpt?.capsules)
              ? precomputedFromOpt.capsules
              : null;
          if (!specList) {
            throw new Error(`Missing precomputed capsules for blind item ${id} (silent lexical fallback forbidden)`);
          }
          if (Number.isInteger(precomputedFromOpt?.preprocess_tokens) && precomputedFromOpt.preprocess_tokens >= 0) {
            preprocessTokens = precomputedFromOpt.preprocess_tokens;
          }
          capsules = materializePrecomputedCapsules(specList, sortedHistory, {
            streamId,
            archiveId,
            seqToHash,
          });
        } else if (precomputedMap !== null) {
          const rawEntry = precomputedMap[id];
          const specList = Array.isArray(rawEntry)
            ? rawEntry
            : Array.isArray(rawEntry?.capsules)
              ? rawEntry.capsules
              : null;
          if (!specList) {
            throw new Error(`Missing precomputedCapsulesByItemId entry for ${id} (silent lexical fallback forbidden)`);
          }
          if (Number.isInteger(rawEntry?.preprocess_tokens) && rawEntry.preprocess_tokens >= 0) {
            preprocessTokens = rawEntry.preprocess_tokens;
          }
          capsules = materializePrecomputedCapsules(specList, sortedHistory, {
            streamId,
            archiveId,
            seqToHash,
          });
        } else {
          capsules = buildDeterministicCapsules(sortedHistory, {
            streamId,
            archiveId,
            seqToHash,
          });
        }

        let l2Assets = {
          schema_version: 1,
          capsules: {},
          ob_evidence_map: {},
          corrections: [],
          tombstones: [],
        };
        for (const capsule of capsules) l2Assets.capsules[capsule.capsule_id] = capsule;

        if (!config.disableTombstoneAndHash) {
          for (const tomb of tombstones) {
            l2Assets = core.addL2Tombstone(l2Assets, {
              stream_id: streamId,
              archive_id: archiveId,
              seq_start: tomb.seq_start,
              seq_end: tomb.seq_end,
              reason: tomb.reason,
              deleted_at: tomb.deleted_at,
            });
          }
        }

        let hotIndex = core.verifiedHotIndex(l2Assets, manifest, null);
        if (!config.disableTombstoneAndHash) {
          const inv = core.invalidateTombstonedEntries(hotIndex, manifest, l2Assets.tombstones);
          if (inv?.ok) hotIndex = inv.hotIndex;
        }

        return {
          core,
          tempDir,
          sortedHistory,
          manifest,
          l2Assets,
          hotIndex,
          capsuleCount: capsules.length,
          tombstoneCount: config.disableTombstoneAndHash ? 0 : tombstones.length,
          preprocessTokens,
          dispose,
        };
      } catch (err) {
        dispose();
        throw err;
      }
    },

    /**
     * Online query phase (timed separately by the trusted harness as `latency_ms`):
     * Stage C match -> E1 pre-gate -> Stage D cold unpack -> E2 post-gate -> render.
     */
    async retrieve(blindInput, prepared) {
      const {
        scope,
        query,
        query_ts: queryTs,
        token_budget: inputBudget,
      } = blindInput ?? {};
      if (typeof scope !== 'string' || !scope) throw new TypeError('blindInput.scope is required');
      if (typeof query !== 'string') throw new TypeError('blindInput.query must be a string');
      const tokenBudget = Number.isFinite(inputBudget) ? inputBudget : DEFAULT_TOKEN_BUDGET;

      const {
        core,
        tempDir,
        sortedHistory,
        manifest,
        l2Assets,
        hotIndex,
        capsuleCount,
        tombstoneCount,
        preprocessTokens = 0,
      } = prepared;

      // 6. Stage C — deterministic hot matching.
      const matchRes = core.matchHotEntries(hotIndex.entries, { text: query, scope });

      // 7. Stage E1 — real runGateE1 unless ablated.
      let e1Res;
      if (config.disableE1Gate) {
        e1Res = { passed: matchRes.candidates, rejected: [] };
      } else {
        e1Res = core.runGateE1(matchRes.candidates, {
          scope,
          now_ts: queryTs,
          usageMap: hotIndex.usage,
          budgets: {
            e1MaxCandidates: config.e1MaxCandidates,
            e2MaxInjectedSegments: config.e2MaxInjectedSegments,
            e2MaxTokens: tokenBudget,
            staleRelativeDays: config.staleRelativeDays,
          },
          explicitRecall: false,
          cooldownMs: 0,
        });
      }

      if (!e1Res.passed || e1Res.passed.length === 0) {
        return {
          selected_seqs: [],
          inject_text: '',
          inject_tokens: 0,
          truncated_seqs: [],
          is_readonly_fenced: false,
          preprocess_tokens: preprocessTokens,
          diagnostics: {
            adapter: config.name,
            matched_count: matchRes.candidates.length,
            e1_passed_count: 0,
            e1_rejected_count: e1Res.rejected?.length ?? 0,
            e1_rejected_reasons: (e1Res.rejected ?? []).map((r) => ({
              capsule_id: r.capsule_id,
              reason: r.reason,
            })),
            e2_accepted_count: 0,
            e2_rejected_count: 0,
            e2_rejected_reasons: [],
            capsule_count: capsuleCount,
            tombstone_count: tombstoneCount,
            cold_unpack_calls: 0,
          },
        };
      }

      // 8. Stage D — cold unpack via real unpackCapsuleCold (hash + fail-closed
      // tombstone checks), or raw-history bypass in the ablated adapter.
      const deadlineMs = performance.now() + 5000;
      const unpackedItems = [];
      let coldUnpackCalls = 0;
      for (const cand of e1Res.passed) {
        let unpacked;
        if (config.disableTombstoneAndHash) {
          const dRef = cand.entry?.d_ref;
          const events = sortedHistory
            .filter((t) => t.seq >= dRef.seq_start && t.seq <= dRef.seq_end)
            .map((t) => ({ seq: t.seq, ts: String(t.ts), role: String(t.role), text: String(t.text) }));
          unpacked = {
            ok: true,
            capsule_id: cand.capsule_id,
            d_ref: dRef,
            segments: [{
              ok: true,
              d_ref: dRef,
              events,
              span: {
                first_ts: events[0]?.ts ?? null,
                last_ts: events[events.length - 1]?.ts ?? null,
                count: events.length,
              },
              warnings: [],
            }],
            all_events: events,
            warnings: [],
          };
        } else {
          coldUnpackCalls += 1;
          unpacked = core.unpackCapsuleCold(manifest, cand.entry, {
            l2Assets,
            deadlineMs,
            maxBytes: 16 * 1024 * 1024,
            maxLineBytes: 8 * 1024 * 1024,
            allowedRoots: [tempDir],
          });
        }
        unpackedItems.push({
          capsule_id: cand.capsule_id,
          candidate: cand,
          entry: cand.entry,
          unpacked,
        });
      }

      // 9. Stage E2 — real runGateE2 unless ablated.
      let e2Res;
      if (config.disableE2Gate) {
        const accepted = [];
        const rejected = [];
        for (const item of unpackedItems) {
          if (item.unpacked?.ok && Array.isArray(item.unpacked.all_events) && item.unpacked.all_events.length > 0) {
            accepted.push({ ...item, entry: item.entry, candidate: item.candidate });
          } else {
            rejected.push({ capsule_id: item.capsule_id, reason: item.unpacked?.code ?? 'unpack_failed' });
          }
        }
        e2Res = { accepted, rejected, total_estimated_tokens: 0 };
      } else {
        e2Res = core.runGateE2(unpackedItems, {
          now_ts: queryTs,
          budgets: {
            e1MaxCandidates: config.e1MaxCandidates,
            e2MaxInjectedSegments: config.e2MaxInjectedSegments,
            e2MaxTokens: tokenBudget,
            staleRelativeDays: config.staleRelativeDays,
          },
          explicitRecall: false,
          staleUnspecifiedPolicy: 'tag',
        });
      }

      // 10. Single-variable ablation packing (P1 #1): keep the exact same
      // packer, maxTurns, and chronological order across all ablations so E2
      // ablation isolates runGateE2 cleanly without confounding packing behavior.
      const rankedTurns = [];
      const seenSeqs = new Set();
      for (const item of e2Res.accepted ?? []) {
        const events = Array.isArray(item.unpacked?.all_events) ? item.unpacked.all_events : [];
        for (const ev of events) {
          if (!Number.isInteger(ev?.seq) || seenSeqs.has(ev.seq)) continue;
          seenSeqs.add(ev.seq);
          rankedTurns.push({
            seq: ev.seq,
            ts: String(ev.ts),
            role: String(ev.role),
            text: String(ev.text),
          });
        }
      }
      const readonlyFence = !config.disableReadonlyFence;
      const packed = packTurnsWithinBudget(rankedTurns, {
        tokenBudget,
        readonlyFence,
        maxTurns: config.e2MaxInjectedSegments,
        preserveChronologicalOrder: true,
      });

      return {
        ...packed,
        preprocess_tokens: preprocessTokens,
        diagnostics: {
          adapter: config.name,
          capsule_count: capsuleCount,
          matched_count: matchRes.candidates.length,
          e1_passed_count: e1Res.passed.length,
          e1_rejected_count: e1Res.rejected?.length ?? 0,
          e1_rejected_reasons: (e1Res.rejected ?? []).map((r) => ({
            capsule_id: r.capsule_id,
            reason: r.reason,
          })),
          e2_accepted_count: (e2Res.accepted ?? []).length,
          e2_rejected_count: (e2Res.rejected ?? []).length,
          e2_rejected_reasons: (e2Res.rejected ?? []).map((r) => ({
            capsule_id: r.capsule_id,
            reason: r.reason,
          })),
          tombstone_count: tombstoneCount,
          cold_unpack_calls: coldUnpackCalls,
        },
      };
    },

    async run(blindInput, runOptions = {}) {
      const prepared = await this.prepare(blindInput, runOptions);
      try {
        return await this.retrieve(blindInput, prepared, runOptions);
      } finally {
        prepared.dispose();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Exported configurations: 1 full + 4 precise ablations
// ---------------------------------------------------------------------------

export function createTrnaLexicalAdapter(options = {}) {
  return createTrnaAdapter({ ...options, name: 'trna-lexical' });
}
export function createTrnaWithoutE1GateAdapter(options = {}) {
  return createTrnaAdapter({ ...options, name: 'trna w/o E1 Gate', disableE1Gate: true });
}
export function createTrnaWithoutE2GateAdapter(options = {}) {
  return createTrnaAdapter({ ...options, name: 'trna w/o E2 Gate', disableE2Gate: true });
}
export function createTrnaWithoutTombstoneAndHashAdapter(options = {}) {
  return createTrnaAdapter({
    ...options,
    name: 'trna w/o Tombstone & Hash',
    disableTombstoneAndHash: true,
  });
}
export function createTrnaWithoutReadonlyFenceAdapter(options = {}) {
  return createTrnaAdapter({
    ...options,
    name: 'trna w/o Readonly Fence',
    disableReadonlyFence: true,
  });
}

export function createAllTrnaAdapters(options = {}) {
  return [
    createTrnaLexicalAdapter(options),
    createTrnaWithoutE1GateAdapter(options),
    createTrnaWithoutE2GateAdapter(options),
    createTrnaWithoutTombstoneAndHashAdapter(options),
    createTrnaWithoutReadonlyFenceAdapter(options),
  ];
}

export default createTrnaAdapter;
