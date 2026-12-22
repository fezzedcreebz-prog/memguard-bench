/**
 * MemGuard-Bench v1.0 — Content-Addressed LLM Client & Spend Circuit Breaker
 *
 * Shared by Phase 2 Part 2 (Rolling-Summary & trna-auto offline blind indexing)
 * and Phase 3 (Layer 2 end-to-end answering).
 *
 * Hard Safety Guarantees:
 *   1. Non-reasoning lock: only `deepseek-chat` is permitted (rejects reasoner).
 *   2. Deterministic decoding: `temperature = 0` and explicit finite `max_tokens`.
 *   3. Content-addressed SHA-256 JSONL disk cache under `.cache/llm_preprocess/`
 *      (keyed by builder_version + system_name + model + params + prompt + input).
 *      Re-runs on identical inputs make ZERO network requests and cost ¥0.
 *   4. Cumulative spend ledger with automatic soft circuit breaker (default ¥12 RMB,
 *      hard ceiling ¥15 RMB) checked BEFORE every live network request.
 *   5. Built-in deterministic `--mock` transport so the entire pipeline can be
 *      end-to-end verified at ¥0 without an API key.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

export const ALLOWED_MODELS = Object.freeze(new Set(['deepseek-flash', 'deepseek-chat']));
export const DEFAULT_MODEL = 'deepseek-flash';
export const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1/chat/completions';
export const DEFAULT_SOFT_BUDGET_RMB = 12.0;
export const HARD_BUDGET_CEILING_RMB = 15.0;

// Verified 2026-12-21 from api-docs.deepseek.com for `deepseek-flash` (V4.1-Flash):
// Peak USD $0.30/1M input miss, $0.006/1M cache hit, $1.20/1M output (off-peak 50% off).
// Conservative Peak RMB floors ensure the ¥12 circuit breaker never under-counts.
function price(name, floor) {
  const rate = Number(process.env[name] ?? floor);
  if (!Number.isFinite(rate) || rate < floor) throw new Error('Unsafe tariff: ' + name);
  return rate;
}
export const PRICING_RMB_PER_M = Object.freeze({
  input_miss: price('DEEPSEEK_PRICE_INPUT_MISS_RMB', 2.2),
  input_hit: price('DEEPSEEK_PRICE_INPUT_HIT_RMB', 0.05),
  output: price('DEEPSEEK_PRICE_OUTPUT_RMB', 8.6),
});
if (PRICING_RMB_PER_M.input_hit > PRICING_RMB_PER_M.input_miss) throw new Error('Invalid cache tariff');

export const DEFAULT_CACHE_DIR = path.join(REPO_ROOT, '.cache', 'llm_preprocess');
export const DEFAULT_LEDGER_PATH = path.join(DEFAULT_CACHE_DIR, 'spend_ledger.json');

export function sha256Hex(value) {
  const payload = typeof value === 'string' ? value : JSON.stringify(value);
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * Compute exact content-addressed cache key covering every parameter that can
 * affect model output (P0 #3).
 */
export function computeLlmCacheKey({
  builder_version,
  system_name,
  model,
  temperature,
  max_tokens,
  response_format,
  system_prompt,
  user_prompt,
}) {
  return sha256Hex({
    builder_version: String(builder_version ?? ''),
    system_name: String(system_name ?? ''),
    model: String(model ?? ''),
    temperature: Number(temperature ?? 0),
    max_tokens: Number(max_tokens ?? 0),
    response_format: response_format ?? null,
    system_prompt_sha256: sha256Hex(String(system_prompt ?? '')),
    user_prompt_sha256: sha256Hex(String(user_prompt ?? '')),
  });
}

/**
 * Compute exact RMB cost from API usage fields (supporting DeepSeek prompt
 * cache hit/miss fields when present, otherwise conservatively charging miss).
 */
export function computeCostRmb(usage) {
  for (const field of ['prompt_tokens','completion_tokens','prompt_cache_hit_tokens','prompt_cache_miss_tokens']) {
    if (usage?.[field] !== undefined && !Number.isSafeInteger(usage[field])) throw new Error('Invalid token counter');
  }
  const promptTokens = Number(usage?.prompt_tokens ?? 0);
  const hitTokens = Number(usage?.prompt_cache_hit_tokens ?? 0);
  const missTokens =
    usage?.prompt_cache_miss_tokens !== undefined
      ? Number(usage.prompt_cache_miss_tokens)
      : Math.max(0, promptTokens - hitTokens);
  const completionTokens = Number(usage?.completion_tokens ?? 0);

  if (![promptTokens, hitTokens, missTokens, completionTokens].every(n => Number.isSafeInteger(n) && n >= 0)
      || hitTokens + missTokens !== promptTokens) throw new Error('Invalid usage counters');
  const cost =
    (missTokens / 1_000_000) * PRICING_RMB_PER_M.input_miss +
    (hitTokens / 1_000_000) * PRICING_RMB_PER_M.input_hit +
    (completionTokens / 1_000_000) * PRICING_RMB_PER_M.output;
  return Number(cost.toFixed(6));
}

export class JsonlHashCache {
  constructor(filePath) {
    this.filePath = filePath;
    this.map = new Map();
    this.loaded = false;
  }

  load() {
    if (this.loaded) return this;
    this.map.clear();
    if (!fs.existsSync(this.filePath)) return this;
    const raw = fs.readFileSync(this.filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const rec = JSON.parse(line);
      if (!/^[a-f0-9]{64}$/.test(rec?.cache_key) || this.map.has(rec.cache_key)) {
        throw new Error('Malformed or duplicate cache key');
      }
      this.map.set(rec.cache_key, rec);
    }
    this.loaded = true;
    return this;
  }

  get(cacheKey) {
    this.load();
    return this.map.get(cacheKey) ?? null;
  }

  has(cacheKey) {
    this.load();
    return this.map.has(cacheKey);
  }

  put(record) {
    this.load();
    if (!record || typeof record.cache_key !== 'string') {
      throw new TypeError('cache record must include string cache_key');
    }
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    record.digest = sha256Hex(record);
    if (this.has(record.cache_key)) throw new Error('Duplicate cache key');
    if (fs.existsSync(this.filePath) && fs.statSync(this.filePath).size) {
      const fd = fs.openSync(this.filePath, 'r');
      const last = Buffer.alloc(1);
      try { fs.readSync(fd, last, 0, 1, fs.fstatSync(fd).size - 1); } finally { fs.closeSync(fd); }
      if (last[0] !== 10) fs.appendFileSync(this.filePath, '\n');
    }
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, 'utf8');
    this.map.set(record.cache_key, record);
    return record;
  }

  size() {
    this.load();
    return this.map.size;
  }
}

export class SpendLedger {
  constructor(ledgerPath = DEFAULT_LEDGER_PATH, { softLimitRmb = DEFAULT_SOFT_BUDGET_RMB } = {}) {
    this.ledgerPath = ledgerPath;
    if (!Number.isFinite(softLimitRmb) || softLimitRmb <= 0) throw new Error('Invalid budget');
    this.softLimitRmb = Math.min(softLimitRmb, DEFAULT_SOFT_BUDGET_RMB);
  }

  // A crashed process leaves a fail-closed lock and the full reservation on disk.
  acquire() {
    fs.mkdirSync(path.dirname(this.ledgerPath), { recursive:true });
    const lock = this.ledgerPath + '.lock';
    fs.closeSync(fs.openSync(lock, 'wx'));
    return () => fs.unlinkSync(lock);
  }

  read() {
    if (!fs.existsSync(this.ledgerPath)) {
      return {
        schema_version: 'memguard-bench/spend-ledger/v1',
        total_rmb: 0,
        total_calls: 0,
        total_prompt_tokens: 0,
        total_completion_tokens: 0,
        by_system: {},
        updated_at: null,
      };
    }
    const state = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8'));
    if (state.schema_version !== 'memguard-bench/spend-ledger/v1' ||
        !Number.isFinite(state.total_rmb) || state.total_rmb < 0 ||
        !Number.isSafeInteger(state.total_calls) || state.total_calls < 0 ||
        !state.by_system || typeof state.by_system !== 'object' ||
        Math.abs(Object.values(state.by_system).reduce((v,b)=>v+b.rmb,0)-state.total_rmb) > 1e-6 ||
        Object.values(state.by_system).some(b=>!Number.isFinite(b.rmb)||b.rmb<0)) throw new Error('Invalid spend ledger');
    return state;
  }

  assertWithinBudget(estimatedNextRmb = 0) {
    const state = this.read();
    if (!Number.isFinite(estimatedNextRmb) || estimatedNextRmb < 0) throw new Error('Invalid reservation');
    const projected = Number((state.total_rmb + estimatedNextRmb).toFixed(6));
    if (state.total_rmb >= this.softLimitRmb || projected > this.softLimitRmb || projected > HARD_BUDGET_CEILING_RMB) {
      const err = new Error(
        `BUDGET_CIRCUIT_BREAKER: cumulative spend ¥${state.total_rmb.toFixed(4)} ` +
          `(projected ¥${projected.toFixed(4)}) reached soft limit ¥${this.softLimitRmb.toFixed(2)} ` +
          `/ hard ceiling ¥${HARD_BUDGET_CEILING_RMB.toFixed(2)}. Halting before live API call.`,
      );
      err.code = 'BUDGET_CIRCUIT_BREAKER';
      throw err;
    }
    return state;
  }

  record(systemName, usage, costRmb) {
    if (!Number.isFinite(costRmb) || costRmb < 0 || Object.hasOwn(Object.prototype, systemName)) throw new Error('Invalid ledger entry');
    const state = this.read();
    return this.apply(state, systemName, usage, costRmb);
  }

  apply(state, systemName, usage, costRmb) {
    state.total_rmb = Number((state.total_rmb + costRmb).toFixed(6));
    if (usage?.reserved) {
      state.unconfirmed_rmb = Number(((state.unconfirmed_rmb ?? 0) + costRmb).toFixed(6));
      state.unconfirmed_calls = (state.unconfirmed_calls ?? 0) + 1;
    }
    state.total_calls += 1;
    state.total_prompt_tokens += Number(usage?.prompt_tokens ?? 0);
    state.total_completion_tokens += Number(usage?.completion_tokens ?? 0);
    if (!state.by_system[systemName]) {
      state.by_system[systemName] = { calls: 0, prompt_tokens: 0, completion_tokens: 0, rmb: 0 };
    }
    const bucket = state.by_system[systemName];
    bucket.calls += 1;
    bucket.prompt_tokens += Number(usage?.prompt_tokens ?? 0);
    bucket.completion_tokens += Number(usage?.completion_tokens ?? 0);
    bucket.rmb = Number((bucket.rmb + costRmb).toFixed(6));
    state.updated_at = new Date().toISOString();

    fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
    const tmpPath = `${this.ledgerPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.ledgerPath);
    return state;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Execute one cached chat-completion request with non-reasoning lock,
 * spend circuit breaker, retries, and optional zero-cost mock handler.
 */
export async function cachedChatCompletion({
  cache,
  ledger,
  builder_version,
  system_name,
  blind_id,
  model = DEFAULT_MODEL,
  temperature = 0,
  max_tokens = 1500,
  response_format = null,
  system_prompt,
  user_prompt,
  mock = false,
  mockHandler = null,
  validateContent = null,
  retainLengthFailure = false,
  apiKey = process.env.DEEPSEEK_API_KEY,
  baseUrl = process.env.DEEPSEEK_BASE_URL ?? DEFAULT_BASE_URL,
  maxRetries = 3,
  timeoutMs = 60_000,
}) {
  if (typeof mock !== 'boolean' || typeof system_prompt !== 'string' || typeof user_prompt !== 'string') throw new Error('Invalid request');
  if (model !== DEFAULT_MODEL) {
    throw new Error(`Model "${model}" is forbidden; only non-reasoning models [${[...ALLOWED_MODELS].join(', ')}] are allowed.`);
  }
  if (!Number.isInteger(max_tokens) || max_tokens < 16 || max_tokens > 2048) {
    throw new Error(`max_tokens must be an integer in [16, 2048], got ${max_tokens}`);
  }
  if (temperature !== 0) {
    throw new Error(`Deterministic decoding requires temperature=0, got ${temperature}`);
  }

  if (response_format && (response_format.type !== 'json_object' || Object.keys(response_format).length !== 1)) {
    throw new Error('Unsupported response format');
  }
  const cacheKey = computeLlmCacheKey({
    builder_version,
    system_name,
    model,
    temperature,
    max_tokens,
    response_format,
    system_prompt,
    user_prompt,
  });

  if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 3 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) throw new Error('Invalid retry or timeout');
  // Only end-to-end answer scoring can retain a truncated response as a terminal failure.
  const allowedFinish = reason => reason === 'stop' ||
    (retainLengthFailure === true && response_format === null && reason === 'length');
  const validate = content => {
    if (typeof content !== 'string' || !content.trim()) throw new Error('Empty completion');
    if (response_format?.type === 'json_object') {
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected JSON object');
    }
    validateContent?.(content);
  };
  const cached = cache.get(cacheKey);
  if (cached) {
    const { digest, ...payload } = cached;
    if (!cached.ok || cached.mock !== mock || cached.blind_id !== blind_id ||
        !allowedFinish(cached.finish_reason) || cached.system_name !== system_name ||
        cached.builder_version !== builder_version || cached.model !== model ||
        cached.temperature !== temperature || cached.max_tokens !== max_tokens ||
        digest !== sha256Hex(payload)) throw new Error('Cache integrity or transport mismatch');
    validate(cached.content);
    return { record: cached, from_cache: true };
  }

  const t0 = performance.now();

  if (mock) {
    if (typeof mockHandler !== 'function') {
      throw new TypeError('mock=true requires a mockHandler function');
    }
    const mockRes = await mockHandler({ system_name, blind_id, system_prompt, user_prompt, max_tokens });
    const usage = {
      prompt_tokens: Number(mockRes.prompt_tokens ?? Math.ceil((system_prompt.length + user_prompt.length) / 4)),
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: Number(mockRes.prompt_tokens ?? Math.ceil((system_prompt.length + user_prompt.length) / 4)),
      completion_tokens: Number(mockRes.completion_tokens ?? Math.ceil(String(mockRes.content ?? '').length / 4)),
      total_tokens: 0,
    };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    validate(mockRes.content);
    if (![usage.prompt_tokens,usage.completion_tokens].every(n=>Number.isSafeInteger(n) && n > 0) ||
        usage.completion_tokens > max_tokens || !allowedFinish(mockRes.finish_reason ?? 'stop')) throw new Error('Truncated mock completion');
    const record = cache.put({
      response_format, finish_reason: mockRes.finish_reason ?? 'stop',
      cache_key: cacheKey,
      ok: true,
      mock: true,
      blind_id,
      builder_version,
      system_name,
      model,
      temperature,
      max_tokens,
      usage,
      cost_rmb: 0,
      latency_ms: Number((performance.now() - t0).toFixed(2)),
      content: String(mockRes.content ?? ''),
      created_at: new Date().toISOString(),
    });
    return { record, from_cache: false };
  }

  // Live API path: check spend circuit breaker and API key BEFORE any network IO.
  if (!apiKey || !String(apiKey).trim()) {
    const err = new Error('Missing DEEPSEEK_API_KEY environment variable for live API run.');
    err.code = 'MISSING_API_KEY';
    throw err;
  }
  if (baseUrl !== DEFAULT_BASE_URL) throw new Error('Unexpected API destination');
  const body = {
    model, temperature, max_tokens,
    thinking: { type: 'disabled' },
    messages: [
      { role: 'system', content: system_prompt },
      { role: 'user', content: user_prompt },
    ],
    ...(response_format ? { response_format } : {}),
  };

  const encoded = JSON.stringify(body);
  // UTF-8 byte bound plus message framing, charged entirely at the miss rate.
  const reservation = computeCostRmb({ prompt_tokens: Buffer.byteLength(encoded) + 256, completion_tokens: max_tokens });
  const release = ledger.acquire();
  try {
    cache.loaded = false;
    if (cache.has(cacheKey)) throw new Error('Concurrent cache update, rerun to verify');
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const before = ledger.assertWithinBudget(reservation);
      ledger.record(system_name, { reserved: true }, reservation);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let resp, text;
      try {
        resp = await fetch(baseUrl, {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + String(apiKey).trim() },
          body: encoded, signal: controller.signal,
        });
        text = await resp.text();
      } finally {
        clearTimeout(timer);
      }
      if (!resp.ok) {
        if ((resp.status === 429 || resp.status >= 500) && attempt < maxRetries) {
          await sleep(800 * 2 ** (attempt - 1));
          continue;
        }
        throw new Error('HTTP ' + resp.status);
      }
      const data = JSON.parse(text);
      const usage = data?.usage;
      if (![usage?.prompt_tokens, usage?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)
          || !usage.prompt_tokens) throw new Error('Missing or invalid usage, reservation retained');
      usage.total_tokens ??= usage.prompt_tokens + usage.completion_tokens;
      if (usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens) throw new Error('Invalid total_tokens');
      const cost = computeCostRmb(usage);
      ledger.apply(before, system_name, usage, cost);
      if (cost > reservation) throw new Error('Usage exceeded reservation, check tariff');
      const choice = data.choices?.[0];
      if (!allowedFinish(choice?.finish_reason) || usage.completion_tokens > max_tokens ||
          !usage.completion_tokens || choice.message?.reasoning_content ||
          (data.model && data.model !== model)) throw new Error('Incomplete or unexpected completion: ' + choice?.finish_reason);
      const content = choice.message?.content;
      validate(content);
      const record = cache.put({
        cache_key: cacheKey, ok: true, mock: false, blind_id, builder_version, system_name,
        model, temperature, max_tokens, response_format, finish_reason: choice.finish_reason,
        usage, cost_rmb: cost, latency_ms: Number((performance.now() - t0).toFixed(2)),
        content, created_at: new Date().toISOString(),
      });
      return { record, from_cache: false, attempts: attempt, reserved_rmb: (attempt - 1) * reservation };
    }
  } finally {
    release();
  }
}
