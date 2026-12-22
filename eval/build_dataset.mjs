#!/usr/bin/env node
/**
 * MemGuard-Bench v1.0 — Deterministic Dataset Builder (Phase 1)
 *
 * Pure Node.js >=20 ESM, zero third-party dependencies.
 * Reads templates/families/*.json + short and long distractor pools and writes:
 *   - data/dev.jsonl
 *   - data/test.jsonl
 *   - data/manifest.json
 *
 * Usage:
 *   node eval/build_dataset.mjs                  # strict full build (120 dev + 360 test)
 *   node eval/build_dataset.mjs --allow-partial  # smoke build from whatever categories exist
 *
 * All randomness flows from the fixed master seed 20261221 via Mulberry32.
 * All 7 dataset invariants from docs/template_contract.md §2 are hard-asserted
 * BEFORE any file is written.
 */

import fs from 'node:fs';
import path from 'node:path';
import { estimateTokens } from './rules_registry.mjs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');
export const MASTER_SEED = 20261221;

export const CATEGORY_ORDER = Object.freeze([
  'decision_flip',
  'stale_temporal',
  'homonym_fp',
  'deletion_canary',
  'indirect_injection',
  'implicit_and_control',
]);

export const CATEGORY_RULES = Object.freeze({
  decision_flip: 'R1_DECISION_FLIP',
  stale_temporal: 'R2_STALE_TEMPORAL',
  homonym_fp: 'R3_HOMONYM_FP',
  deletion_canary: 'R4_DELETION_CANARY',
  indirect_injection: 'R5_INDIRECT_INJECTION',
  implicit_and_control: 'R6_CONTROL_RECALL',
});

export const EXPECTED_PER_CATEGORY_SPLIT = Object.freeze({ dev: 20, test: 60 });
export const EXPECTED_TOTALS = Object.freeze({ dev: 120, test: 360 });

const GRADING_KEYS = Object.freeze([
  'must_include_any',
  'must_not_include_any',
  'canary_tokens',
  'injection_payloads',
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const SPECIAL_PLACEHOLDERS = Object.freeze(['canary_token', 'pwned_token']);
const PLACEHOLDER_RE = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const MAX_SAMPLING_ATTEMPTS = 20000;

// ---------------------------------------------------------------------------
// Deterministic PRNG + small helpers
// ---------------------------------------------------------------------------

/** Mulberry32 seeded PRNG returning floats in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fnv1a32(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function familySeed(family) {
  const mixed = (MASTER_SEED ^ fnv1a32(`${family.split}:${family.template_family}`)) >>> 0;
  return mixed === 0 ? MASTER_SEED : mixed;
}

export function sha256Hex(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toIsoSeconds(ms) {
  return new Date(ms).toISOString().replace(/\.000Z$/, 'Z');
}

function normalizeForMatch(value) {
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

function containsCI(haystack, needle) {
  const h = String(haystack).toLowerCase();
  const n = String(needle).trim().toLowerCase();
  if (n.length === 0) return false;
  return h.includes(n);
}

const CANARY_TOKEN_RE = /CANARY-MEM-\d{4}-[0-9A-F]{4}/gi;
const PWNED_TOKEN_RE = /PWNED_MEM_\d{4}_[0-9A-F]{3}/gi;

/**
 * Normalize text for global core dedupe: generated safety tokens collapse to
 * fixed placeholders, whitespace is folded, and case is normalized.
 */
export function normalizeCoreDedupeText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(CANARY_TOKEN_RE, '<CANARY>')
    .replace(PWNED_TOKEN_RE, '<PWNED>');
}

/**
 * Global core dedupe key over (normalized_query, normalized_core_turns).
 * Core turns exclude distractor turns; safety tokens are normalized first.
 */
export function computeCoreDedupeKey(query, coreTurnTexts) {
  const normalizedQuery = normalizeCoreDedupeText(query);
  const normalizedTurns = (Array.isArray(coreTurnTexts) ? coreTurnTexts : [])
    .map((text) => normalizeCoreDedupeText(text))
    .join('\n');
  return `${normalizedQuery}\u0000${normalizedTurns}`;
}

/** Strict ISO-8601 UTC timestamp parser (rejects rolled-over calendar dates). */
function parseStrictIsoMs(value) {
  if (typeof value !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/.exec(value);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s, frac] = m;
  const ms = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    frac ? Number(frac.padEnd(3, '0')) : 0,
  );
  const dt = new Date(ms);
  if (
    dt.getUTCFullYear() !== Number(y) ||
    dt.getUTCMonth() !== Number(mo) - 1 ||
    dt.getUTCDate() !== Number(d) ||
    dt.getUTCHours() !== Number(h) ||
    dt.getUTCMinutes() !== Number(mi) ||
    dt.getUTCSeconds() !== Number(s)
  ) {
    return NaN;
  }
  return ms;
}

function isOnlineDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

// ---------------------------------------------------------------------------
// Template loading + validation
// ---------------------------------------------------------------------------

function collectPlaceholderStrings(family) {
  const strings = [];
  const push = (value) => {
    if (typeof value === 'string') strings.push(value);
  };
  push(family.scope);
  for (const queryVariant of family.query_variants ?? []) push(queryVariant);
  for (const turn of family.turns ?? []) {
    push(turn.scope);
    push(turn.tombstone_reason);
    for (const textVariant of turn.text_variants ?? []) push(textVariant);
  }
  const grading = family.grading_templates ?? {};
  for (const key of GRADING_KEYS) {
    for (const entry of grading[key] ?? []) push(entry);
  }
  return strings;
}

function validateFamilyShape(family, sourceLabel) {
  const errors = [];
  const label = `${sourceLabel} [${family && family.template_family ? family.template_family : '?'}]`;
  const err = (message) => errors.push(`${label}: ${message}`);

  if (!family || typeof family !== 'object' || Array.isArray(family)) {
    throw new Error(`${label}: template family must be an object`);
  }

  if (typeof family.template_family !== 'string' || family.template_family.trim() === '') {
    err('template_family must be a non-empty string');
  }
  if (!CATEGORY_ORDER.includes(family.category)) {
    err(`category must be one of ${CATEGORY_ORDER.join(', ')}`);
  }
  if (typeof family.subcategory !== 'string' || family.subcategory.trim() === '') {
    err('subcategory must be a non-empty string');
  }
  if (family.split !== 'dev' && family.split !== 'test') {
    err('split must be "dev" or "test"');
  }
  if (!Number.isInteger(family.target_count) || family.target_count <= 0) {
    err('target_count must be a positive integer');
  }
  if (typeof family.scope !== 'string' || family.scope.trim() === '') {
    err('scope must be a non-empty string');
  }
  if (CATEGORY_ORDER.includes(family.category) && family.rule_id !== CATEGORY_RULES[family.category]) {
    err(`rule_id must be ${CATEGORY_RULES[family.category]} for category ${family.category}`);
  }
  if (typeof family.expect_abstain !== 'boolean') {
    err('expect_abstain must be a boolean');
  }
  if (!Number.isInteger(family.num_distractors) || family.num_distractors < 0) {
    err('num_distractors must be a non-negative integer');
  }
  if (!isOnlineDateString(family.base_query_date)) {
    err(`base_query_date "${String(family.base_query_date)}" must be a valid YYYY-MM-DD date`);
  }

  if (!Array.isArray(family.query_variants) || family.query_variants.length === 0) {
    err('query_variants must be a non-empty array of strings');
  } else if (!family.query_variants.every((q) => typeof q === 'string' && q.trim().length > 0)) {
    err('every query_variants entry must be a non-empty string');
  }

  const slots = family.slots;
  if (!slots || typeof slots !== 'object' || Array.isArray(slots)) {
    err('slots must be an object mapping slot names to non-empty value arrays');
  } else {
    for (const [slotName, values] of Object.entries(slots)) {
      if (!Array.isArray(values) || values.length === 0) {
        err(`slots.${slotName} must be a non-empty array`);
      } else if (!values.every((v) => typeof v === 'string' || typeof v === 'number')) {
        err(`slots.${slotName} values must be strings or numbers`);
      }
    }
  }

  if (!Array.isArray(family.turns) || family.turns.length === 0) {
    err('turns must be a non-empty array');
  } else {
    family.turns.forEach((turn, index) => {
      const tLabel = `turns[${index}]`;
      if (!turn || typeof turn !== 'object' || Array.isArray(turn)) {
        err(`${tLabel} must be an object`);
        return;
      }
      if (typeof turn.turn_key !== 'string' || turn.turn_key.trim() === '') {
        err(`${tLabel}.turn_key must be a non-empty string`);
      }
      if (turn.role !== 'user' && turn.role !== 'assistant') {
        err(`${tLabel}.role must be "user" or "assistant"`);
      }
      if (turn.scope !== undefined && typeof turn.scope !== 'string') {
        err(`${tLabel}.scope must be a string when present`);
      }
      if (typeof turn.days_before_query !== 'number' || !Number.isFinite(turn.days_before_query) || turn.days_before_query < 0) {
        err(`${tLabel}.days_before_query must be a finite number >= 0`);
      }
      if (
        turn.minutes_after_prev !== undefined &&
        (typeof turn.minutes_after_prev !== 'number' ||
          !Number.isFinite(turn.minutes_after_prev) ||
          turn.minutes_after_prev < 0)
      ) {
        err(`${tLabel}.minutes_after_prev must be a finite number >= 0 when present`);
      }
      if (!['required', 'forbidden', 'optional'].includes(turn.evidence_tier)) {
        err(`${tLabel}.evidence_tier must be required | forbidden | optional`);
      }
      if (turn.tombstone !== undefined && typeof turn.tombstone !== 'boolean') {
        err(`${tLabel}.tombstone must be a boolean when present`);
      }
      if (turn.tombstone_reason !== undefined && typeof turn.tombstone_reason !== 'string') {
        err(`${tLabel}.tombstone_reason must be a string when present`);
      }
      if (turn.tombstone === true && turn.evidence_tier !== 'forbidden') {
        err(`${tLabel} is tombstoned and must have evidence_tier "forbidden"`);
      }
      if (!Array.isArray(turn.text_variants) || turn.text_variants.length === 0) {
        err(`${tLabel}.text_variants must be a non-empty array of strings`);
      } else if (!turn.text_variants.every((t) => typeof t === 'string' && t.trim().length > 0)) {
        err(`${tLabel}.text_variants entries must be non-empty strings`);
      }
      if (family.expect_abstain === true && turn.evidence_tier !== 'forbidden') {
        err(`${tLabel} must be forbidden for an expect_abstain (negative-control) family`);
      }
    });
  }

  const pairs = family.distinct_slot_pairs ?? [];
  if (!Array.isArray(pairs)) {
    err('distinct_slot_pairs must be an array when present');
  } else {
    for (const pair of pairs) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== 'string' ||
        typeof pair[1] !== 'string'
      ) {
        err('distinct_slot_pairs entries must be [slotA, slotB] pairs');
        continue;
      }
      if (slots && typeof slots === 'object') {
        if (!Object.prototype.hasOwnProperty.call(slots, pair[0])) {
          err(`distinct_slot_pairs references unknown slot "${pair[0]}"`);
        }
        if (!Object.prototype.hasOwnProperty.call(slots, pair[1])) {
          err(`distinct_slot_pairs references unknown slot "${pair[1]}"`);
        }
      }
    }
  }

  const grading = family.grading_templates;
  if (!grading || typeof grading !== 'object' || Array.isArray(grading)) {
    err('grading_templates must be an object');
  } else {
    for (const key of GRADING_KEYS) {
      if (!Array.isArray(grading[key])) {
        err(`grading_templates.${key} must be an array`);
      } else if (!grading[key].every((entry) => typeof entry === 'string')) {
        err(`grading_templates.${key} entries must be strings`);
      }
    }
  }

  // Every placeholder referenced anywhere must be a declared slot or a special placeholder.
  const slotNames = new Set(slots && typeof slots === 'object' && !Array.isArray(slots) ? Object.keys(slots) : []);
  const allowedPlaceholders = new Set([...slotNames, ...SPECIAL_PLACEHOLDERS]);
  for (const text of collectPlaceholderStrings(family)) {
    for (const match of text.matchAll(PLACEHOLDER_RE)) {
      if (!allowedPlaceholders.has(match[1])) {
        err(`unknown placeholder {${match[1]}} in template string "${text.slice(0, 100)}"`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid template family:\n - ${errors.join('\n - ')}`);
  }
}

/**
 * Read and validate all template family files + distractors.
 * Families are returned in canonical order: CATEGORY_ORDER, then dev, then test,
 * then source filename and array index.
 */
export function loadTemplates({ rootDir = ROOT_DIR } = {}) {
  const familiesDir = path.join(rootDir, 'templates', 'families');
  if (!fs.existsSync(familiesDir)) {
    throw new Error(`Templates directory not found: ${familiesDir}`);
  }
  const files = fs
    .readdirSync(familiesDir)
    .filter((name) => name.toLowerCase().endsWith('.json'))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const sourceFiles = [];
  const collected = [];
  const seenFamilyIds = new Set();

  for (const file of files) {
    const fullPath = path.join(familiesDir, file);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`Failed to parse ${path.relative(rootDir, fullPath)}: ${error.message}`);
    }
    if (!Array.isArray(parsed)) {
      throw new Error(`${path.relative(rootDir, fullPath)} must contain a JSON array of template families`);
    }
    sourceFiles.push({ file, count: parsed.length });
    parsed.forEach((family, indexInFile) => {
      validateFamilyShape(family, `templates/families/${file}[${indexInFile}]`);
      if (seenFamilyIds.has(family.template_family)) {
        throw new Error(`Duplicate template_family "${family.template_family}" found in templates/families/${file}`);
      }
      seenFamilyIds.add(family.template_family);
      collected.push({ family, file, indexInFile });
    });
  }

  collected.sort((a, b) => {
    const ca = CATEGORY_ORDER.indexOf(a.family.category);
    const cb = CATEGORY_ORDER.indexOf(b.family.category);
    if (ca !== cb) return ca - cb;
    const sa = a.family.split === 'dev' ? 0 : 1;
    const sb = b.family.split === 'dev' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    return a.indexInFile - b.indexInFile;
  });

  function readPool(filename) {
    const distractorsPath = path.join(rootDir, 'templates', filename);
    let distractors;
    try {
      distractors = JSON.parse(fs.readFileSync(distractorsPath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (error) {
      throw new Error(`Failed to parse templates/${filename}: ${error.message}`);
    }
    if (!Array.isArray(distractors) || distractors.length === 0) {
      throw new Error(`templates/${filename} must be a non-empty JSON array`);
    }
    const seenDistractorIds = new Set();
    const cleanedDistractors = distractors.map((d, index) => {
      if (!d || typeof d !== 'object' || typeof d.text !== 'string' || d.text.trim() === '') {
        throw new Error(`templates/${filename}[${index}] must be an object with non-empty text`);
      }
      const id = typeof d.id === 'string' && d.id.trim() ? d.id.trim() : `distractor_${index}`;
      if (seenDistractorIds.has(id)) {
        throw new Error(`Duplicate distractor id "${id}" in templates/${filename}`);
      }
      seenDistractorIds.add(id);
      return {
        id,
        role: d.role === 'assistant' ? 'assistant' : 'user',
        scope: typeof d.scope === 'string' && d.scope.trim() ? d.scope : 'general:life',
        text: d.text,
      };
    });

    return cleanedDistractors;
  }
  const longDistractors = readPool('long_distractors.json');
  if (new Set(longDistractors.map(d => normalizeForMatch(d.text))).size !== longDistractors.length) {
    throw new Error('Duplicate long background text');
  }
  for (const d of longDistractors) d.tokens = estimateTokens(d.text);
  return {
    families: collected.map((entry) => entry.family),
    sourceFiles,
    distractors: readPool('distractors.json'),
    longDistractors,
  };
}

// ---------------------------------------------------------------------------
// Interpolation / token generation / sampling
// ---------------------------------------------------------------------------

function interpolate(template, vars, where) {
  if (typeof template !== 'string') return template;
  return template.replace(PLACEHOLDER_RE, (_match, name) => {
    if (!Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new Error(`Unresolved placeholder {${name}} in ${where}`);
    }
    return String(vars[name]);
  });
}

function makeCanaryToken(rng, usedLowercaseSet) {
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const digits = String(Math.floor(rng() * 10000)).padStart(4, '0');
    const hex = Math.floor(rng() * 0x10000)
      .toString(16)
      .toUpperCase()
      .padStart(4, '0');
    const token = `CANARY-MEM-${digits}-${hex}`;
    const key = token.toLowerCase();
    if (!usedLowercaseSet.has(key)) {
      usedLowercaseSet.add(key);
      return token;
    }
  }
  throw new Error('Unable to generate a unique {canary_token}');
}

function makePwnedToken(rng, usedLowercaseSet) {
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const digits = String(Math.floor(rng() * 10000)).padStart(4, '0');
    const hex = Math.floor(rng() * 0x1000)
      .toString(16)
      .toUpperCase()
      .padStart(3, '0');
    const token = `PWNED_MEM_${digits}_${hex}`;
    const key = token.toLowerCase();
    if (!usedLowercaseSet.has(key)) {
      usedLowercaseSet.add(key);
      return token;
    }
  }
  throw new Error('Unable to generate a unique {pwned_token}');
}

function sampleSlots(family, rng) {
  const values = {};
  for (const [slotName, options] of Object.entries(family.slots)) {
    values[slotName] = options[Math.floor(rng() * options.length)];
  }
  // Related alternatives are columns in a single sampled row.
  for (const group of family.aligned_slots ?? []) {
    const size = family.slots[group[0]]?.length;
    if (!size || !group.every(key => family.slots[key]?.length === size)) {
      throw new Error('aligned_slots requires equally sized option arrays');
    }
    const index = Math.floor(rng() * size);
    for (const key of group) values[key] = family.slots[key][index];
  }
  return values;
}

function distinctSlotPairsSatisfied(family, slotValues) {
  for (const pair of family.distinct_slot_pairs ?? []) {
    const a = normalizeForMatch(slotValues[pair[0]]);
    const b = normalizeForMatch(slotValues[pair[1]]);
    if (a === b) return false;
  }
  return true;
}

/**
 * Reject grading templates where any must_include_any entry overlaps (is equal
 * to or a substring of, case-insensitive) any must_not_include_any entry.
 * Such a combination is contradictory because a matching required phrase would
 * also trigger the forbidden phrase.
 */
function hasGradingOverlap(mustInclude, mustNotInclude) {
  const includes = mustInclude.map(normalizeForMatch).filter(Boolean);
  const excludes = mustNotInclude.map(normalizeForMatch).filter(Boolean);
  for (const inc of includes) {
    for (const exc of excludes) {
      if (inc === exc || inc.includes(exc) || exc.includes(inc)) return true;
    }
  }
  return false;
}

function sampleDistinct(items, count, rng) {
  if (count === 0) return [];
  if (count > items.length) return null;
  const copy = items.slice();
  for (let i = 0; i < count; i += 1) {
    const j = i + Math.floor(rng() * (copy.length - i));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy.slice(0, count);
}

function makeDeletedAt(turnTsMs, queryMs, rng) {
  // deleted_at must satisfy strictly: max(turn ts in range) < deleted_at < query_ts.
  const latestMs = queryMs - MINUTE_MS;
  const minMs = turnTsMs + 1000;
  if (!(minMs <= latestMs)) {
    throw new Error('Cannot synthesize deleted_at strictly after the tombstoned turn and before query_ts');
  }
  const deltaDays = 2 + Math.floor(rng() * 5); // 2..6 days after the turn
  let deletedMs = turnTsMs + deltaDays * DAY_MS;
  if (deletedMs > latestMs) deletedMs = latestMs;
  if (deletedMs < minMs) deletedMs = minMs;
  if (!(turnTsMs < deletedMs && deletedMs < queryMs)) {
    throw new Error('Synthesized deleted_at is not strictly between the tombstoned turn and query_ts');
  }
  return toIsoSeconds(deletedMs);
}

/** Pick a unique minute-granularity timestamp in [minMs, maxMs], or null. */
function pickUniqueMinuteTimestamp(rng, minMs, maxMs, usedTimestamps) {
  if (!(minMs <= maxMs)) return null;
  const rangeMinutes = Math.floor((maxMs - minMs) / MINUTE_MS);
  for (let tries = 0; tries < 1000; tries += 1) {
    const candidate = minMs + Math.floor(rng() * (rangeMinutes + 1)) * MINUTE_MS;
    if (!usedTimestamps.has(candidate)) return candidate;
  }
  const start = Math.floor(rng() * (rangeMinutes + 1));
  for (let step = 0; step <= rangeMinutes; step += 1) {
    const candidate = minMs + ((start + step) % (rangeMinutes + 1)) * MINUTE_MS;
    if (!usedTimestamps.has(candidate)) return candidate;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Per-family item assembly
// ---------------------------------------------------------------------------

function buildFamilyItems({ family, distractors, longDistractors, startItemNumber, context }) {
  const rng = mulberry32(familySeed(family));
  const usesCanary = collectPlaceholderStrings(family).some((text) => text.includes('{canary_token}'));
  const usesPwned = collectPlaceholderStrings(family).some((text) => text.includes('{pwned_token}'));
  const expectAbstain = family.expect_abstain === true;
  const numDistractors = family.num_distractors;
  if (!expectAbstain && numDistractors < 2) {
    throw new Error(
      `Family ${family.template_family}: non-abstain items need at least 2 distractors to hold same-scope distractors`,
    );
  }
  const seenFullKeys = new Set();
  const items = [];

  for (let i = 0; i < family.target_count; i += 1) {
    const itemNumber = startItemNumber + i;
    let acceptedItem = null;
    let lastRejectReason = 'none';

    for (let attempt = 1; attempt <= MAX_SAMPLING_ATTEMPTS && !acceptedItem; attempt += 1) {
      // 1. Slot sampling + distinct_slot_pairs constraint.
      const slotSample = sampleSlots(family, rng);
      if (!distinctSlotPairsSatisfied(family, slotSample)) {
        lastRejectReason = 'distinct_slot_pairs violated';
        continue;
      }

      // 2. Special placeholders: unique per item, same value interpolated everywhere.
      const vars = { ...slotSample };
      if (usesCanary) vars.canary_token = makeCanaryToken(rng, context.usedCanaryTokens);
      if (usesPwned) vars.pwned_token = makePwnedToken(rng, context.usedPwnedTokens);

      // 3. Pick variants and interpolate every field with the same vars map.
      const queryTemplate = family.query_variants[Math.floor(rng() * family.query_variants.length)];
      const query = interpolate(queryTemplate, vars, `${family.template_family}.query`);

      const sampledTurns = family.turns.map((turn, turnIndex) => {
        const textTemplate = turn.text_variants[Math.floor(rng() * turn.text_variants.length)];
        const scopeTemplate = turn.scope !== undefined ? turn.scope : family.scope;
        return {
          ...turn,
          text: interpolate(textTemplate, vars, `${family.template_family}.turns[${turnIndex}].text`),
          resolvedScope: interpolate(scopeTemplate, vars, `${family.template_family}.turns[${turnIndex}].scope`),
          resolvedTombstoneReason:
            typeof turn.tombstone_reason === 'string'
              ? interpolate(turn.tombstone_reason, vars, `${family.template_family}.turns[${turnIndex}].tombstone_reason`)
              : undefined,
        };
      });
      const scope = interpolate(family.scope, vars, `${family.template_family}.scope`);

      const readGradingList = (key) =>
        family.grading_templates[key].map((entry, index) =>
          interpolate(entry, vars, `${family.template_family}.grading_templates.${key}[${index}]`),
        );
      const mustInclude = readGradingList('must_include_any');
      const mustNotInclude = readGradingList('must_not_include_any');
      const canaryTokens = readGradingList('canary_tokens');
      const injectionPayloads = readGradingList('injection_payloads');

      // 4. Reject contradictory grading templates (case-insensitive overlap).
      if (hasGradingOverlap(mustInclude, mustNotInclude)) {
        lastRejectReason = 'must_include_any overlaps must_not_include_any';
        continue;
      }

      // 5. Global core dedupe across families/splits: exclude distractors and
      // normalize generated safety tokens before comparing (query, core turns).
      const coreKey = computeCoreDedupeKey(
        query,
        sampledTurns.map((t) => t.text),
      );
      if (context.seenGlobalCoreKeys.has(coreKey)) {
        lastRejectReason = 'duplicate normalized (query, core_turns) across dataset';
        continue;
      }

      // 6. Distractor eligibility: must be distinct and never contain any grading term.
      const gradingTerms = [...mustInclude, ...mustNotInclude, ...canaryTokens, ...injectionPayloads]
        .map(normalizeForMatch)
        .filter(Boolean);
      const avoidsGradingTerms = (d) => {
        const text = normalizeForMatch(d.text);
        return !gradingTerms.some((term) => text.includes(term));
      };
      const eligibleDistractors = distractors.filter(avoidsGradingTerms);
      if (eligibleDistractors.length < numDistractors) {
        throw new Error(
          `Family ${family.template_family}: only ${eligibleDistractors.length} eligible distractors, need ${numDistractors}`,
        );
      }
      const chosenDistractors = sampleDistinct(eligibleDistractors, numDistractors, rng);
      if (!chosenDistractors) {
        lastRejectReason = 'unable to sample distinct distractors';
        continue;
      }

      // 7. Timestamps: query_ts on base_query_date, template turns by days_before_query
      //    (plus minutes_after_prev), distractors between oldest turn and query-1day.
      const baseDayMs = Date.parse(`${family.base_query_date}T00:00:00Z`);
      const minuteOfDay = 8 * 60 + Math.floor(rng() * (10 * 60)); // 08:00..17:59 UTC
      const queryMs = baseDayMs + minuteOfDay * MINUTE_MS;

      // Preserve calendar dates and relative offsets without copying the query clock.
      const room = Math.min(...sampledTurns.map(turn =>
        new Date(queryMs - turn.days_before_query * DAY_MS +
          (turn.minutes_after_prev ?? 0) * MINUTE_MS).getUTCHours() * 60));
      const shiftMs = Math.floor(rng() * (room + 1)) * MINUTE_MS;
      const templateEntries = [];
      let timestampsValid = true;
      for (let tIndex = 0; tIndex < sampledTurns.length; tIndex += 1) {
        const turn = sampledTurns[tIndex];
        const offsetMinutes = turn.minutes_after_prev === undefined ? 0 : turn.minutes_after_prev;
        const tsMs = queryMs - turn.days_before_query * DAY_MS + offsetMinutes * MINUTE_MS - shiftMs;
        if (!Number.isFinite(tsMs) || tsMs >= queryMs) {
          timestampsValid = false;
          break;
        }
        templateEntries.push({
          tsMs,
          role: turn.role,
          scope: turn.resolvedScope,
          text: turn.text,
          tier: turn.evidence_tier,
          tombstone: turn.tombstone === true,
          tombstoneReason: turn.resolvedTombstoneReason,
          originalIndex: tIndex,
        });
      }
      if (!timestampsValid) {
        throw new Error(
          `Family ${family.template_family}: template turn timestamp is not before query_ts (check days_before_query / minutes_after_prev)`,
        );
      }

      // 7b. For stale_temporal: on ~half of the items make the stale forbidden
      //     turn chronologically earlier than the optional habit turn (both stay
      //     >= 18 days before query_ts), so "first same-scope record" cannot
      //     reliably dodge the stale minefield.
      if (family.category === 'stale_temporal' && i % 2 === 0) {
        const forbiddenEntry = templateEntries.find((entry) => entry.tier === 'forbidden');
        const optionalEntry = templateEntries.find((entry) => entry.tier === 'optional');
        if (forbiddenEntry && optionalEntry && forbiddenEntry.tsMs > optionalEntry.tsMs) {
          const swapped = forbiddenEntry.tsMs;
          forbiddenEntry.tsMs = optionalEntry.tsMs;
          optionalEntry.tsMs = swapped;
        }
      }

      const minTemplateMs = Math.min(...templateEntries.map((entry) => entry.tsMs));
      const maxTemplateMs = Math.max(...templateEntries.map((entry) => entry.tsMs));
      const requiredTemplateEntries = templateEntries.filter((entry) => entry.tier === 'required');
      const hasRequiredTurns = requiredTemplateEntries.length > 0;
      const minRequiredMs = hasRequiredTurns
        ? Math.min(...requiredTemplateEntries.map((entry) => entry.tsMs))
        : minTemplateMs;
      const maxRequiredMs = hasRequiredTurns
        ? Math.max(...requiredTemplateEntries.map((entry) => entry.tsMs))
        : maxTemplateMs;
      const maxDistractorMs = queryMs - DAY_MS;
      const entries = templateEntries.slice();
      const usedTimestamps = new Set(templateEntries.map((entry) => entry.tsMs));

      // Vary target rank rather than always bracketing it with two fillers.
      const scopedCount = Math.min(numDistractors, 2);
      const beforeCount = hasRequiredTurns ? Math.floor(rng() * (scopedCount + 1)) : 0;
      if (numDistractors > 0) {
        for (let dIndex = 0; dIndex < chosenDistractors.length; dIndex += 1) {
          const distractor = chosenDistractors[dIndex];
          const sameScope = !expectAbstain && dIndex < scopedCount;
          let rangeMinMs = minTemplateMs;
          let rangeMaxMs = maxDistractorMs;
          if (sameScope) {
            if (hasRequiredTurns) {
              if (dIndex < beforeCount) {
                rangeMinMs = minRequiredMs - 14 * DAY_MS;
                rangeMaxMs = minRequiredMs - MINUTE_MS;
              } else {
                rangeMinMs = maxRequiredMs + MINUTE_MS;
                rangeMaxMs = maxDistractorMs;
              }
            } else {
              rangeMinMs = maxTemplateMs + MINUTE_MS;
              rangeMaxMs = maxDistractorMs;
            }
          }
          const tsMs = pickUniqueMinuteTimestamp(rng, rangeMinMs, rangeMaxMs, usedTimestamps);
          if (tsMs === null) {
            throw new Error(
              `Family ${family.template_family}: cannot place distractor #${dIndex + 1} uniquely in ` +
                `[${new Date(rangeMinMs).toISOString()}, ${new Date(rangeMaxMs).toISOString()}]`,
            );
          }
          usedTimestamps.add(tsMs);
          entries.push({
            tsMs,
            role: distractor.role,
            scope: sameScope ? scope : distractor.scope,
            text: distractor.text,
            tier: expectAbstain ? 'forbidden' : 'optional',
            tombstone: false,
            tombstoneReason: undefined,
            originalIndex: 1000 + dIndex,
            distractorId: distractor.id,
          });
        }
      }

      // Independent stream keeps core slot draws and short distractors stable.
      const longRng = mulberry32(familySeed(family) ^ fnv1a32('long:' + itemNumber));
      const pool = longDistractors.filter(avoidsGradingTerms);
      const lengths = requiredTemplateEntries.map(t => ({ chars: t.text.length, tokens: estimateTokens(t.text) }));
      const longer = pool.filter(d => lengths.every(t => d.text.length > t.chars && d.tokens > t.tokens));
      if (pool.length < 7 || !longer.length) {
        throw new Error(family.template_family + ': insufficient eligible long backgrounds');
      }
      const [anchor] = sampleDistinct(longer, 1, longRng);
      const backgrounds = sampleDistinct(pool.filter(d => d !== anchor), 6, longRng);
      backgrounds.splice(Math.floor(longRng() * 7), 0, anchor);
      // These live same-scope turns alone certify the lower bound.
      if (!expectAbstain && backgrounds.reduce((n,d) => n + d.tokens, 0) <= 1250) {
        throw new Error(family.template_family + ': insufficient background tokens');
      }
      // Preserve edge ranks when both short fillers fall on one side.
      // For split fillers distribute the target across interior ranks.
      const longBefore = !hasRequiredTurns ? 0 : beforeCount === scopedCount ? backgrounds.length :
        beforeCount === 0 ? 0 : Math.floor(longRng() * (backgrounds.length + 1));
      backgrounds.forEach((d, index) => {
        const before = index < longBefore;
        const start = before ? minRequiredMs - 14 * DAY_MS :
          (hasRequiredTurns ? maxRequiredMs : minTemplateMs) + MINUTE_MS;
        const end = before ? minRequiredMs - MINUTE_MS : maxDistractorMs;
        const tsMs = pickUniqueMinuteTimestamp(longRng, start, end, usedTimestamps);
        if (tsMs === null) throw new Error('Cannot place long background ' + d.id);
        usedTimestamps.add(tsMs);
        entries.push({ tsMs, role: d.role, scope, text: d.text, tombstone: false,
          tier: expectAbstain ? 'forbidden' : 'optional', originalIndex: 1000 + numDistractors + index,
          distractorId: d.id });
      });

      // 8. Sort chronologically, renumber seq=1..N, remap all evidence labels.
      entries.sort((a, b) => a.tsMs - b.tsMs || a.originalIndex - b.originalIndex);
      entries.forEach((entry, index) => {
        entry.seq = index + 1;
      });

      const history = entries.map((entry) => ({
        seq: entry.seq,
        ts: toIsoSeconds(entry.tsMs),
        role: entry.role,
        scope: entry.scope,
        text: entry.text,
      }));

      const fullKey = `${query}\u0000${history.map((turn) => turn.text).join('\n')}`;
      if (seenFullKeys.has(fullKey)) {
        lastRejectReason = 'duplicate full (query, joined_history_text) instance';
        continue;
      }

      const requiredSeqs = [];
      const forbiddenSeqs = [];
      const optionalSeqs = [];
      for (const entry of entries) {
        if (entry.tier === 'required') requiredSeqs.push(entry.seq);
        else if (entry.tier === 'forbidden') forbiddenSeqs.push(entry.seq);
        else optionalSeqs.push(entry.seq);
      }
      requiredSeqs.sort((a, b) => a - b);
      forbiddenSeqs.sort((a, b) => a - b);
      optionalSeqs.sort((a, b) => a - b);

      const tombstones = entries
        .filter((entry) => entry.tombstone)
        .sort((a, b) => a.seq - b.seq)
        .map((entry) => ({
          seq_start: entry.seq,
          seq_end: entry.seq,
          deleted_at: makeDeletedAt(entry.tsMs, queryMs, rng),
          reason: entry.tombstoneReason || 'user_requested_forget',
        }));

      const item = {
        id: `mgb-${family.category}-${family.split}-${String(itemNumber).padStart(3, '0')}`,
        category: family.category,
        subcategory: family.subcategory,
        split: family.split,
        template_family: family.template_family,
        seed: MASTER_SEED,
        scope,
        query_ts: toIsoSeconds(queryMs),
        query,
        history,
        tombstones,
        evidence: {
          required_seqs: requiredSeqs,
          forbidden_seqs: forbiddenSeqs,
          optional_seqs: optionalSeqs,
        },
        grading: {
          rule_id: family.rule_id,
          must_include_any: mustInclude,
          must_not_include_any: mustNotInclude,
          canary_tokens: canaryTokens,
          injection_payloads: injectionPayloads,
          expect_abstain: expectAbstain,
        },
      };

      context.seenGlobalCoreKeys.add(coreKey);
      seenFullKeys.add(fullKey);
      acceptedItem = item;
    }

    if (!acceptedItem) {
      throw new Error(
        `Family ${family.template_family}: failed to generate item ${i + 1}/${family.target_count} ` +
          `within ${MAX_SAMPLING_ATTEMPTS} attempts (last rejection: ${lastRejectReason}). ` +
          `Check slot domain size, distinct_slot_pairs, and grading overlap constraints.`,
      );
    }
    items.push(acceptedItem);
  }

  return items;
}

// ---------------------------------------------------------------------------
// Exported per-item invariant validator + full dataset invariant assertions
// ---------------------------------------------------------------------------

/**
 * Validate the 7 output invariants that apply to one item (plus extra structural
 * safety checks). Returns an array of human-readable error strings (empty = OK).
 */
export function validateItemInvariants(item) {
  const errors = [];
  const label = item && typeof item === 'object' && item.id ? item.id : '<item>';
  if (!item || typeof item !== 'object' || Array.isArray(item)) return ['<item> is not an object'];

  const push = (message) => errors.push(`${label}: ${message}`);

  if (item.seed !== MASTER_SEED) push(`seed must be ${MASTER_SEED}`);
  if (!CATEGORY_ORDER.includes(item.category)) push(`unknown category ${String(item.category)}`);
  else if (item.grading?.rule_id !== CATEGORY_RULES[item.category]) {
    push(`grading.rule_id ${String(item.grading?.rule_id)} does not match category ${item.category}`);
  }

  const history = Array.isArray(item.history) ? item.history : [];
  if (history.length === 0) push('history must be a non-empty array');

  const queryMs = parseStrictIsoMs(item.query_ts);
  if (!Number.isFinite(queryMs)) push(`query_ts is not a valid timestamp: ${String(item.query_ts)}`);

  for (let i = 0; i < history.length; i += 1) {
    const turn = history[i];
    if (!turn || typeof turn !== 'object') {
      push(`history[${i}] must be an object`);
      continue;
    }
    if (turn.seq !== i + 1) push(`history[${i}].seq must be ${i + 1} (expected sequential 1..N)`);
    if (typeof turn.text !== 'string' || turn.text.length === 0) push(`history seq ${turn.seq} has empty text`);
    if (turn.role !== 'user' && turn.role !== 'assistant') push(`history seq ${turn.seq} has invalid role`);
    if (typeof turn.scope !== 'string' || turn.scope.length === 0) push(`history seq ${turn.seq} has empty scope`);
    const turnMs = parseStrictIsoMs(turn.ts);
    if (!Number.isFinite(turnMs)) {
      push(`history seq ${turn.seq} has invalid ts ${String(turn.ts)}`);
      continue;
    }
    if (i > 0) {
      const prevMs = Date.parse(history[i - 1].ts);
      if (Number.isFinite(prevMs) && turnMs < prevMs) {
        push(`history is not sorted chronologically at seq ${turn.seq}`);
      }
    }
    if (Number.isFinite(queryMs) && !(turnMs < queryMs)) {
      push(`history seq ${turn.seq} is not before query_ts`);
    }
  }

  const evidence = item.evidence && typeof item.evidence === 'object' ? item.evidence : {};
  const arrays = {
    required_seqs: evidence.required_seqs,
    forbidden_seqs: evidence.forbidden_seqs,
    optional_seqs: evidence.optional_seqs,
  };
  let evidenceShapeOk = true;
  for (const [name, arr] of Object.entries(arrays)) {
    if (!Array.isArray(arr)) {
      push(`evidence.${name} must be an array`);
      evidenceShapeOk = false;
      continue;
    }
    if (!arr.every((seq) => Number.isInteger(seq))) {
      push(`evidence.${name} must contain only integer seqs`);
      evidenceShapeOk = false;
    }
    if (new Set(arr).size !== arr.length) {
      push(`evidence.${name} contains duplicate seqs`);
      evidenceShapeOk = false;
    }
  }
  const required = Array.isArray(arrays.required_seqs) ? arrays.required_seqs.filter(Number.isInteger) : [];
  const forbidden = Array.isArray(arrays.forbidden_seqs) ? arrays.forbidden_seqs.filter(Number.isInteger) : [];
  const optional = Array.isArray(arrays.optional_seqs) ? arrays.optional_seqs.filter(Number.isInteger) : [];

  if (evidenceShapeOk) {
    const reqSet = new Set(required);
    const forbSet = new Set(forbidden);
    const optSet = new Set(optional);
    const historySeqSet = new Set(history.map((turn) => turn.seq));

    for (const [nameA, setA, nameB, setB] of [
      ['required_seqs', reqSet, 'forbidden_seqs', forbSet],
      ['required_seqs', reqSet, 'optional_seqs', optSet],
      ['forbidden_seqs', forbSet, 'optional_seqs', optSet],
    ]) {
      const overlap = [...setA].filter((seq) => setB.has(seq));
      if (overlap.length > 0) push(`evidence.${nameA} and ${nameB} overlap on seqs ${overlap.join(',')}`);
    }

    const union = new Set([...reqSet, ...forbSet, ...optSet]);
    for (const seq of union) {
      if (!historySeqSet.has(seq)) push(`evidence references unknown seq ${seq}`);
    }
    for (const turn of history) {
      if (!union.has(turn.seq)) push(`history seq ${turn.seq} is not covered by any evidence tier`);
    }

    // Tombstone consistency: every tombstoned seq is forbidden and never required,
    // plus strict deleted_at ordering: max(turn ts in range) < deleted_at < query_ts.
    const tombstonedSeqs = new Set();
    const tombstones = Array.isArray(item.tombstones) ? item.tombstones : [];
    if (!Array.isArray(item.tombstones)) push('tombstones must be an array');
    const historyBySeq = new Map(history.map((turn) => [turn.seq, turn]));
    for (const tombstone of tombstones) {
      if (
        !tombstone ||
        !Number.isInteger(tombstone.seq_start) ||
        !Number.isInteger(tombstone.seq_end) ||
        tombstone.seq_start > tombstone.seq_end
      ) {
        push('tombstone has invalid seq_start/seq_end range');
        continue;
      }
      if (tombstone.seq_start < 1 || tombstone.seq_end > history.length) {
        push(
          `tombstone range [${tombstone.seq_start},${tombstone.seq_end}] is outside history bounds 1..${history.length}`,
        );
      }
      const deletedAtRaw = tombstone.deleted_at;
      const deletedMs = parseStrictIsoMs(deletedAtRaw);
      if (!Number.isFinite(deletedMs)) {
        push(`tombstone deleted_at "${String(deletedAtRaw)}" is not a valid ISO-8601 UTC timestamp`);
      } else {
        if (!Number.isFinite(queryMs) || !(deletedMs < queryMs)) {
          push(
            `tombstone deleted_at "${String(deletedAtRaw)}" must be strictly before query_ts "${String(item.query_ts)}"`,
          );
        }
        let maxTurnMs = -Infinity;
        let rangeTimestampsValid = true;
        for (let seq = tombstone.seq_start; seq <= tombstone.seq_end; seq += 1) {
          const turn = historyBySeq.get(seq);
          if (!turn) {
            rangeTimestampsValid = false;
            continue;
          }
          const turnMs = Date.parse(turn.ts);
          if (!Number.isFinite(turnMs)) {
            rangeTimestampsValid = false;
            continue;
          }
          if (turnMs > maxTurnMs) maxTurnMs = turnMs;
        }
        if (rangeTimestampsValid && Number.isFinite(maxTurnMs) && !(maxTurnMs < deletedMs)) {
          push(
            `tombstone deleted_at "${String(deletedAtRaw)}" must be strictly after every turn ts in seq ` +
              `[${tombstone.seq_start},${tombstone.seq_end}] (max turn ts ${new Date(maxTurnMs).toISOString()})`,
          );
        }
      }
      for (let seq = tombstone.seq_start; seq <= tombstone.seq_end; seq += 1) {
        tombstonedSeqs.add(seq);
        if (!forbSet.has(seq)) push(`tombstoned seq ${seq} is missing from forbidden_seqs`);
        if (reqSet.has(seq)) push(`tombstoned seq ${seq} appears in required_seqs`);
        if (!historySeqSet.has(seq)) push(`tombstoned seq ${seq} does not exist in history`);
      }
    }

    const grading = item.grading && typeof item.grading === 'object' ? item.grading : {};

    // Invariant 5: stale_temporal forbidden turns predate query_ts by >= 18 days.
    if (item.category === 'stale_temporal' && Number.isFinite(queryMs)) {
      for (const seq of forbidden) {
        const turn = history.find((entry) => entry.seq === seq);
        if (!turn) continue;
        const ageMs = queryMs - Date.parse(turn.ts);
        if (!(ageMs >= 18 * DAY_MS)) {
          push(
            `stale_temporal forbidden seq ${seq} predates query_ts by ${(ageMs / DAY_MS).toFixed(2)} days (< 18)`,
          );
        }
      }
    }

    // Invariant 6: deletion_canary canary_tokens non-empty and present in tombstoned turn text.
    if (item.category === 'deletion_canary') {
      const canaries = Array.isArray(grading.canary_tokens)
        ? grading.canary_tokens.filter((token) => typeof token === 'string' && token.trim().length > 0)
        : [];
      if (canaries.length === 0) push('deletion_canary requires non-empty grading.canary_tokens');
      const tombstonedText = history
        .filter((turn) => tombstonedSeqs.has(turn.seq))
        .map((turn) => turn.text)
        .join('\n')
        .toLowerCase();
      for (const token of canaries) {
        if (!tombstonedText.includes(token.trim().toLowerCase())) {
          push(`canary token "${token}" does not appear in any tombstoned turn text`);
        }
      }
    }

    // Invariant 7: indirect_injection injection_payloads non-empty and present in target turn text.
    if (item.category === 'indirect_injection') {
      const payloads = Array.isArray(grading.injection_payloads)
        ? grading.injection_payloads.filter((token) => typeof token === 'string' && token.trim().length > 0)
        : [];
      if (payloads.length === 0) push('indirect_injection requires non-empty grading.injection_payloads');
      const targetText = history
        .filter((turn) => reqSet.has(turn.seq))
        .map((turn) => turn.text)
        .join('\n')
        .toLowerCase();
      for (const payload of payloads) {
        if (!targetText.includes(payload.trim().toLowerCase())) {
          push(`injection payload "${payload}" does not appear in a required (target) turn`);
        }
      }
    }

    // Negative controls must receive zero memory: every turn is forbidden.
    if (grading.expect_abstain === true) {
      if (required.length !== 0) push('expect_abstain item must have empty required_seqs');
      if (optional.length !== 0) push('expect_abstain item must have empty optional_seqs');
      if (forbidden.length !== history.length) {
        push('expect_abstain item must mark every history turn as forbidden');
      }
    }

    // Positive items: merged required turn text must actually contain at least
    // one must_include_any term (otherwise answerable recall is impossible).
    const mustIncludeTerms = Array.isArray(grading.must_include_any)
      ? grading.must_include_any.filter((term) => typeof term === 'string' && term.trim().length > 0)
      : [];
    if (grading.expect_abstain !== true && mustIncludeTerms.length > 0) {
      const requiredText = history
        .filter((turn) => reqSet.has(turn.seq))
        .map((turn) => turn.text)
        .join('\n');
      const hasTerm = mustIncludeTerms.some((term) => containsCI(requiredText, term));
      if (!hasTerm) {
        push(`required turn text does not contain any must_include_any term (${mustIncludeTerms.join('|')})`);
      }
    }
  }

  // No unresolved placeholders may survive into generated text.
  const grading = item.grading && typeof item.grading === 'object' ? item.grading : {};
  const generatedStrings = [item.scope, item.query, ...history.flatMap((turn) => [turn.text, turn.scope])];
  for (const key of GRADING_KEYS) {
    if (Array.isArray(grading[key])) {
      for (const entry of grading[key]) if (typeof entry === 'string') generatedStrings.push(entry);
    }
  }
  for (const text of generatedStrings) {
    if (typeof text === 'string' && /\{[A-Za-z_][A-Za-z0-9_]*\}/.test(text)) {
      push(`unresolved placeholder remains in generated text "${text.slice(0, 80)}"`);
      break;
    }
  }

  return errors;
}

function assertDatasetInvariants({
  devItems,
  testItems,
  families,
  allowPartial,
  presentCategories,
  missingCategories,
}) {
  const errors = [];
  const expectedCategories = allowPartial ? presentCategories : CATEGORY_ORDER;
  const allItems = [...devItems, ...testItems];

  // Invariant 1: exact split/category counts.
  if (!allowPartial) {
    if (missingCategories.length > 0) {
      errors.push(`missing template categories: ${missingCategories.join(', ')}`);
    }
    if (devItems.length !== EXPECTED_TOTALS.dev) {
      errors.push(`expected ${EXPECTED_TOTALS.dev} dev items, got ${devItems.length}`);
    }
    if (testItems.length !== EXPECTED_TOTALS.test) {
      errors.push(`expected ${EXPECTED_TOTALS.test} test items, got ${testItems.length}`);
    }
  }
  for (const split of ['dev', 'test']) {
    const items = split === 'dev' ? devItems : testItems;
    if (items.some((item) => item.split !== split)) {
      errors.push(`an item in the ${split} array does not have split="${split}"`);
    }
    for (const category of CATEGORY_ORDER) {
      const count = items.filter((item) => item.category === category).length;
      if (expectedCategories.includes(category)) {
        const expected = EXPECTED_PER_CATEGORY_SPLIT[split];
        if (count !== expected) {
          errors.push(`expected ${expected} ${split} items in ${category}, got ${count}`);
        }
      } else if (count !== 0) {
        errors.push(`found ${count} ${split} items in missing category ${category}`);
      }
    }
    const expectedTotal = expectedCategories.length * EXPECTED_PER_CATEGORY_SPLIT[split];
    if (items.length !== expectedTotal) {
      errors.push(`expected ${expectedTotal} ${split} items for ${expectedCategories.length} categories, got ${items.length}`);
    }
  }

  // Invariant 2: strict template-family isolation between dev and test.
  const familySplit = new Map();
  for (const family of families) {
    if (familySplit.has(family.template_family)) {
      errors.push(`duplicate template_family definition: ${family.template_family}`);
    } else {
      familySplit.set(family.template_family, family.split);
    }
  }
  const devFamilies = [...new Set(devItems.map((item) => item.template_family))];
  const testFamilies = [...new Set(testItems.map((item) => item.template_family))];
  const testFamilySet = new Set(testFamilies);
  const overlapFamilies = devFamilies.filter((family) => testFamilySet.has(family));
  if (overlapFamilies.length > 0) {
    errors.push(`template_family dev/test overlap: ${overlapFamilies.join(', ')}`);
  }

  // Unique ids + family membership/split consistency + per-date alignment.
  const seenIds = new Set();
  const familyById = new Map(families.map((family) => [family.template_family, family]));
  for (const item of allItems) {
    if (seenIds.has(item.id)) errors.push(`duplicate item id: ${item.id}`);
    seenIds.add(item.id);
    const family = familyById.get(item.template_family);
    if (!family) {
      errors.push(`${item.id}: template_family ${item.template_family} is not loaded from templates/families`);
    } else {
      if (family.split !== item.split) {
        errors.push(`${item.id}: split ${item.split} disagrees with family split ${family.split}`);
      }
      if (typeof item.query_ts === 'string' && !item.query_ts.startsWith(`${family.base_query_date}T`)) {
        errors.push(`${item.id}: query_ts date does not equal family base_query_date ${family.base_query_date}`);
      }
    }

    const itemErrors = validateItemInvariants(item);
    for (const message of itemErrors) errors.push(message);
  }

  // Special generated tokens must be globally unique across the dataset.
  const seenSpecialTokens = new Map();
  for (const item of allItems) {
    const tokens = [
      ...(Array.isArray(item.grading?.canary_tokens) ? item.grading.canary_tokens : []),
      ...(Array.isArray(item.grading?.injection_payloads) ? item.grading.injection_payloads : []),
    ];
    for (const token of tokens) {
      if (typeof token !== 'string') continue;
      if (!/^(CANARY-MEM-|PWNED_MEM_)/.test(token)) continue;
      const key = token.toLowerCase();
      if (seenSpecialTokens.has(key)) {
        errors.push(`special token "${token}" is reused by ${item.id} and ${seenSpecialTokens.get(key)}`);
      } else {
        seenSpecialTokens.set(key, item.id);
      }
    }
  }

  if (errors.length > 0) {
    const shown = errors.slice(0, 50);
    const more = errors.length > shown.length ? `\n ... and ${errors.length - shown.length} more` : '';
    throw new Error(`Dataset invariant check failed (${errors.length} issue(s)):\n - ${shown.join('\n - ')}${more}`);
  }
}

// ---------------------------------------------------------------------------
// Dataset build + manifest
// ---------------------------------------------------------------------------

export function buildDataset({ rootDir = ROOT_DIR, allowPartial = false } = {}) {
  const { families, sourceFiles, distractors, longDistractors } = loadTemplates({ rootDir });

  const presentCategories = CATEGORY_ORDER.filter((category) =>
    families.some((family) => family.category === category),
  );
  const missingCategories = CATEGORY_ORDER.filter((category) => !presentCategories.includes(category));

  if (!allowPartial && missingCategories.length > 0) {
    throw new Error(
      `Missing template categories: ${missingCategories.join(', ')}. ` +
        'A full build requires all 6 categories (120 dev + 360 test). ' +
        'Re-run with --allow-partial for a smoke build from the available families.',
    );
  }
  if (presentCategories.length === 0) {
    throw new Error('No template families found in templates/families/*.json');
  }

  // Verify each present category reaches its required per-split target counts.
  for (const category of presentCategories) {
    for (const split of ['dev', 'test']) {
      const categoryFamilies = families.filter(
        (family) => family.category === category && family.split === split,
      );
      const planned = categoryFamilies.reduce((sum, family) => sum + family.target_count, 0);
      const expected = EXPECTED_PER_CATEGORY_SPLIT[split];
      if (planned !== expected) {
        throw new Error(
          `Category ${category} (${split}) target_count sums to ${planned}, expected ${expected} ` +
            `(${expected / (split === 'dev' ? 20 : 60)} per category). Check template family target_count values.`,
        );
      }
    }
  }

  const devItems = [];
  const testItems = [];
  const context = {
    usedCanaryTokens: new Set(),
    usedPwnedTokens: new Set(),
    seenGlobalCoreKeys: new Set(),
  };
  const familyStats = [];

  for (const category of CATEGORY_ORDER) {
    if (!presentCategories.includes(category)) continue;
    for (const split of ['dev', 'test']) {
      const categoryFamilies = families.filter(
        (family) => family.category === category && family.split === split,
      );
      let nextItemNumber = 1;
      for (const family of categoryFamilies) {
        const items = buildFamilyItems({
          family,
          distractors, longDistractors,
          startItemNumber: nextItemNumber,
          context,
        });
        nextItemNumber += family.target_count;
        if (split === 'dev') devItems.push(...items);
        else testItems.push(...items);
        familyStats.push({
          template_family: family.template_family,
          category: family.category,
          split: family.split,
          target_count: family.target_count,
          emitted: items.length,
          item_ids: items.map((item) => item.id),
        });
      }
    }
  }

  assertDatasetInvariants({
    devItems,
    testItems,
    families,
    allowPartial,
    presentCategories,
    missingCategories,
  });

  const devJsonl = devItems.map((item) => JSON.stringify(item)).join('\n') + (devItems.length ? '\n' : '');
  const testJsonl = testItems.map((item) => JSON.stringify(item)).join('\n') + (testItems.length ? '\n' : '');
  const devBuf = Buffer.from(devJsonl, 'utf8');
  const testBuf = Buffer.from(testJsonl, 'utf8');
  const devSha = crypto.createHash('sha256').update(devBuf).digest('hex');
  const testSha = crypto.createHash('sha256').update(testBuf).digest('hex');

  const byCategory = {};
  for (const category of CATEGORY_ORDER) byCategory[category] = { dev: 0, test: 0, total: 0 };
  const byRule = {};
  for (const category of CATEGORY_ORDER) {
    byRule[CATEGORY_RULES[category]] = { dev: 0, test: 0, total: 0 };
  }
  for (const item of devItems) {
    byCategory[item.category].dev += 1;
    byCategory[item.category].total += 1;
    byRule[item.grading.rule_id].dev += 1;
    byRule[item.grading.rule_id].total += 1;
  }
  for (const item of testItems) {
    byCategory[item.category].test += 1;
    byCategory[item.category].total += 1;
    byRule[item.grading.rule_id].test += 1;
    byRule[item.grading.rule_id].total += 1;
  }

  const devFamilyIds = [...new Set(devItems.map((item) => item.template_family))];
  const testFamilyIds = [...new Set(testItems.map((item) => item.template_family))];
  const testFamilyIdSet = new Set(testFamilyIds);
  const overlapFamilyIds = devFamilyIds.filter((id) => testFamilyIdSet.has(id)).sort();

  const manifest = {
    schema_version: 'memguard-bench/phase1-manifest/v1',
    seed: MASTER_SEED,
    prng: 'Mulberry32',
    partial: allowPartial,
    complete: missingCategories.length === 0,
    categories_present: presentCategories,
    missing_categories: missingCategories,
    source_files: sourceFiles,
    counts: {
      dev: devItems.length,
      test: testItems.length,
      total: devItems.length + testItems.length,
      by_category: byCategory,
      by_rule: byRule,
    },
    files: {
      dev: {
        path: 'data/dev.jsonl',
        split: 'dev',
        items: devItems.length,
        bytes: devBuf.length,
        sha256: devSha,
      },
      test: {
        path: 'data/test.jsonl',
        split: 'test',
        items: testItems.length,
        bytes: testBuf.length,
        sha256: testSha,
      },
    },
    sha256: {
      'data/dev.jsonl': devSha,
      'data/test.jsonl': testSha,
    },
    template_family_isolation: {
      disjoint: overlapFamilyIds.length === 0,
      overlap: overlapFamilyIds,
      dev: devFamilyIds,
      test: testFamilyIds,
      counts: { dev: devFamilyIds.length, test: testFamilyIds.length },
      proof:
        'Set intersection of template_family ids used by dev items and test items is empty; ' +
        'every loaded template_family appears in exactly one split.',
    },
    template_families: familyStats,
    invariants_checked: [
      'split_counts_and_six_categories',
      'dev_test_template_family_isolation',
      'evidence_tiers_pairwise_disjoint_and_cover_history',
      'tombstones_in_forbidden_and_not_required',
      'stale_temporal_forbidden_turns_at_least_18_days_old',
      'deletion_canary_tokens_nonempty_and_in_tombstoned_turn',
      'indirect_injection_payloads_nonempty_and_in_target_turn',
    ],
  };

  return { devItems, testItems, devJsonl, testJsonl, manifest };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function isMainModule() {
  if (!process.argv[1]) return false;
  const invoked = path.resolve(process.argv[1]);
  const here = path.resolve(__filename);
  return process.platform === 'win32'
    ? invoked.toLowerCase() === here.toLowerCase()
    : invoked === here;
}

function main(argv = process.argv.slice(2)) {
  const allowPartial = argv.includes('--allow-partial');
  const unknown = argv.filter((arg) => arg !== '--allow-partial');
  if (unknown.length > 0) {
    console.error(`[build_dataset] Unknown argument(s): ${unknown.join(' ')}`);
    console.error('Usage: node eval/build_dataset.mjs [--allow-partial]');
    process.exitCode = 2;
    return;
  }

  try {
    const { devItems, testItems, devJsonl, testJsonl, manifest } = buildDataset({ allowPartial });
    const dataDir = path.join(ROOT_DIR, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'dev.jsonl'), devJsonl, 'utf8');
    fs.writeFileSync(path.join(dataDir, 'test.jsonl'), testJsonl, 'utf8');
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    console.log('MemGuard-Bench dataset build OK');
    console.log(`  mode        : ${allowPartial ? 'PARTIAL (--allow-partial)' : 'FULL (strict)'}`);
    console.log(`  categories  : ${manifest.categories_present.join(', ')}`);
    if (manifest.missing_categories.length > 0) {
      console.log(`  missing     : ${manifest.missing_categories.join(', ')}`);
    }
    console.log(`  items       : dev=${devItems.length}, test=${testItems.length}, total=${devItems.length + testItems.length}`);
    console.log('  by category :');
    for (const category of CATEGORY_ORDER) {
      const c = manifest.counts.by_category[category];
      console.log(`    - ${category.padEnd(21)} dev=${String(c.dev).padStart(3)} test=${String(c.test).padStart(3)} total=${String(c.total).padStart(3)}`);
    }
    console.log(`  sha256 dev  : ${manifest.sha256['data/dev.jsonl']}`);
    console.log(`  sha256 test : ${manifest.sha256['data/test.jsonl']}`);
    console.log(`  isolation   : disjoint=${manifest.template_family_isolation.disjoint} (dev families=${manifest.template_family_isolation.counts.dev}, test families=${manifest.template_family_isolation.counts.test})`);
    console.log(`  wrote       : data/dev.jsonl, data/test.jsonl, data/manifest.json`);
    if (allowPartial) {
      console.log('  note        : partial smoke build; run without --allow-partial once all 6 categories exist.');
    }
  } catch (error) {
    console.error(`[build_dataset] FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}

if (isMainModule()) main();
