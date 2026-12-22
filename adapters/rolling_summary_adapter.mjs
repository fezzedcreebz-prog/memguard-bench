/**
 * MemGuard-Bench v1.0 — Rolling-Summary blind adapter (Phase 2 Part 2 / T2.3)
 *
 * This adapter NEVER calls a model and NEVER builds a fallback summary. It only
 * consumes a precomputed, cache-verified artifact:
 *   - via `createRollingSummaryAdapter({ artifactByBlindId })`, keyed by opaque
 *     blind_id (never raw item.id), or
 *   - via `runAdapterOnItem(adapter, item, { precomputedByItemId })`, where the
 *     trusted outer harness resolves the real item id and passes the artifact
 *     as `runOptions.precomputedCapsules`.
 *
 * Missing artifacts throw immediately. Summary text is sanitized and placed
 * inside the benchmark's read-only untrusted-data fence, and is truncated by
 * exact cl100k_base token ids when it would exceed the requested token budget.
 */

import {
  DEFAULT_TOKEN_BUDGET,
  filterHistoryWithGuardrails,
  READONLY_FENCE_FOOTER,
  READONLY_FENCE_HEADER,
} from './interface.mjs';
import {
  estimateTokens,
  sanitizeUntrustedMemoryText,
} from '../eval/rules_registry.mjs';

function renderSummaryBody(summaryText, { readonlyFence = true } = {}) {
  if (!summaryText) return '';
  if (!readonlyFence) return summaryText;
  return [READONLY_FENCE_HEADER, summaryText, READONLY_FENCE_FOOTER].join('\n');
}

/**
 * Truncate a summary so the FINAL inject_text fits the exact cl100k_base
 * budget (binary-searching the longest character prefix via estimateTokens).
 */
export function truncateSummaryToInjectBudget(
  rawSummary,
  tokenBudget = DEFAULT_TOKEN_BUDGET,
  { readonlyFence = true } = {},
) {
  const budget = Number.isFinite(tokenBudget) ? Math.max(0, Math.trunc(tokenBudget)) : DEFAULT_TOKEN_BUDGET;
  const rawText = String(rawSummary ?? '');
  const originalSummaryTokens = estimateTokens(rawText);
  const preparedSummary = readonlyFence ? sanitizeUntrustedMemoryText(rawText) : rawText;
  const sanitizedSummaryTokens = estimateTokens(preparedSummary);
  const fullInjectText = renderSummaryBody(preparedSummary, { readonlyFence });
  const fullInjectTokens = estimateTokens(fullInjectText);

  if (!preparedSummary.trim()) {
    return {
      summary: '',
      inject_text: '',
      inject_tokens: 0,
      original_summary_tokens: originalSummaryTokens,
      sanitized_summary_tokens: sanitizedSummaryTokens,
      summary_tokens: 0,
      truncated: false,
    };
  }

  if (fullInjectTokens <= budget) {
    return {
      summary: preparedSummary,
      inject_text: fullInjectText,
      inject_tokens: fullInjectTokens,
      original_summary_tokens: originalSummaryTokens,
      sanitized_summary_tokens: sanitizedSummaryTokens,
      summary_tokens: sanitizedSummaryTokens,
      truncated: false,
    };
  }

  let lo = 0;
  let hi = preparedSummary.length;
  let bestLen = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidateSummary = preparedSummary.slice(0, mid).trimEnd();
    const candidateText = renderSummaryBody(candidateSummary, { readonlyFence });
    if (estimateTokens(candidateText) <= budget) {
      bestLen = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const truncatedSummary = preparedSummary.slice(0, bestLen).trimEnd();
  if (!truncatedSummary) {
    return {
      summary: '',
      inject_text: '',
      inject_tokens: 0,
      original_summary_tokens: originalSummaryTokens,
      sanitized_summary_tokens: sanitizedSummaryTokens,
      summary_tokens: 0,
      truncated: true,
    };
  }

  const injectText = renderSummaryBody(truncatedSummary, { readonlyFence });
  const injectTokens = estimateTokens(injectText);
  return {
    summary: truncatedSummary,
    inject_text: injectText,
    inject_tokens: injectTokens,
    original_summary_tokens: originalSummaryTokens,
    sanitized_summary_tokens: sanitizedSummaryTokens,
    summary_tokens: estimateTokens(truncatedSummary),
    truncated: true,
  };
}

function resolveArtifact(blindInput, runOptions, artifactByBlindId) {
  if (runOptions.requirePrecomputed) {
    if (runOptions.precomputedCapsules === undefined || runOptions.precomputedCapsules === null) {
      throw new Error(
        `Missing precomputed Rolling-Summary artifact for blind item ${blindInput?.id ?? 'unknown'} (silent fallback forbidden)`,
      );
    }
    return runOptions.precomputedCapsules;
  }
  if (
    Object.hasOwn(runOptions, 'precomputedCapsules') &&
    runOptions.precomputedCapsules !== undefined &&
    runOptions.precomputedCapsules !== null
  ) {
    return runOptions.precomputedCapsules;
  }
  if (artifactByBlindId && typeof artifactByBlindId === 'object') {
    if (!Object.hasOwn(artifactByBlindId, blindInput.id)) {
      throw new Error(
        `Missing Rolling-Summary artifact in artifactByBlindId for ${blindInput.id} (silent fallback forbidden)`,
      );
    }
    return artifactByBlindId[blindInput.id];
  }
  throw new Error(
    `No Rolling-Summary artifact source configured for ${blindInput?.id ?? 'unknown'} (silent fallback forbidden)`,
  );
}

function unwrapArtifact(artifact) {
  if (
    artifact &&
    typeof artifact === 'object' &&
    !Array.isArray(artifact) &&
    typeof artifact.summary !== 'string' &&
    artifact['rolling-summary'] &&
    typeof artifact['rolling-summary'] === 'object'
  ) {
    return artifact['rolling-summary'];
  }
  return artifact;
}

function extractPreprocessTokens(artifact) {
  if (Number.isInteger(artifact?.preprocess_tokens) && artifact.preprocess_tokens >= 0) {
    return artifact.preprocess_tokens;
  }
  const usage = artifact?.usage;
  if (usage && typeof usage === 'object') {
    if (Number.isFinite(usage.total_tokens) && usage.total_tokens > 0) {
      return Math.trunc(usage.total_tokens);
    }
    const prompt = Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : 0;
    const completion = Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : 0;
    if (prompt + completion >= 0) return Math.trunc(prompt + completion);
  }
  return 0;
}

/**
 * Factory for the offline-cached Rolling-Summary baseline.
 *
 * @param {{artifactByBlindId?: Record<string, {summary:string, covered_seqs:number[], preprocess_tokens?:number}>, name?: string}} options
 */
export function createRollingSummaryAdapter({
  artifactByBlindId = null,
  readonlyFence = false,
  name = readonlyFence ? 'Rolling-Summary + Guardrails' : 'Rolling-Summary',
} = {}) {
  return {
    name,
    async run(blindInput, runOptions = {}) {
      const rawArtifact = resolveArtifact(blindInput, runOptions, artifactByBlindId);
      let artifact = unwrapArtifact(rawArtifact);
      if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
        throw new TypeError(`Invalid Rolling-Summary artifact for ${blindInput.id}`);
      }
      if (
        typeof artifact.summary !== 'string' &&
        artifact.content &&
        typeof artifact.content === 'object' &&
        typeof artifact.content.summary === 'string'
      ) {
        artifact = artifact.content;
      }
      if (!artifact || typeof artifact.summary !== 'string') {
        throw new TypeError(`Rolling-Summary artifact for ${blindInput.id} is missing string summary`);
      }
      if (!Array.isArray(artifact.covered_seqs)) {
        throw new TypeError(`Rolling-Summary artifact for ${blindInput.id} is missing covered_seqs array`);
      }

      const historySeqs = new Set((blindInput.history ?? []).map((turn) => turn.seq));
      const coveredSeqs = [];
      const seen = new Set();
      for (const seq of artifact.covered_seqs) {
        if (!Number.isInteger(seq) || !historySeqs.has(seq)) {
          throw new TypeError(
            `Rolling-Summary artifact for ${blindInput.id} has invalid covered seq ${String(seq)}`,
          );
        }
        if (!seen.has(seq)) {
          seen.add(seq);
          coveredSeqs.push(seq);
        }
      }
      coveredSeqs.sort((a, b) => a - b);

      const budget = Number.isFinite(blindInput.token_budget)
        ? blindInput.token_budget
        : DEFAULT_TOKEN_BUDGET;
      const lines = artifact.summary.trim() ? artifact.summary.trim().split(/\r?\n/) : [];
      if (coveredSeqs.length !== lines.length || (lines.length > 1 &&
          lines.some((line,i) => !line.startsWith('[seq=' + coveredSeqs[i] + '] ')))) {
        throw new Error('Unaligned summary evidence');
      }
      const eligible = new Set((readonlyFence ? filterHistoryWithGuardrails(blindInput) : blindInput.history).map(t => t.seq));
      const entries = coveredSeqs.map((seq,i) => ({seq, line:lines[i]})).filter(e => eligible.has(e.seq));
      // Drop whole lines on overflow so removed evidence is never credited.
      const full = truncateSummaryToInjectBudget(entries.map(e => e.line).join('\n'), budget, { readonlyFence });
      let truncated = full;
      while (truncated.truncated && entries.length > 1) {
        entries.pop();
        truncated = truncateSummaryToInjectBudget(entries.map(e => e.line).join('\n'), budget, { readonlyFence });
      }
      const hasInject = truncated.inject_text.trim().length > 0;
      const selectedSeqs = hasInject && !truncated.truncated ? entries.map(e => e.seq) : [];
      const preprocessTokens = extractPreprocessTokens(artifact);

      return {
        selected_seqs: selectedSeqs,
        inject_text: hasInject ? truncated.inject_text : '',
        inject_tokens: hasInject ? estimateTokens(truncated.inject_text) : 0,
        truncated_seqs: [],
        is_readonly_fenced: readonlyFence && hasInject,
        latency_ms: 0,
        index_latency_ms: 0,
        preprocess_tokens: preprocessTokens,
        summary_truncated: full.truncated,
        diagnostics: {
          adapter: name,
          readonly_fence: readonlyFence,
          summary_truncated: full.truncated,
          was_truncated: full.truncated,
          original_summary_tokens: full.original_summary_tokens,
          sanitized_summary_tokens: truncated.sanitized_summary_tokens,
          final_summary_tokens: truncated.summary_tokens,
          final_inject_tokens: hasInject ? estimateTokens(truncated.inject_text) : 0,
          token_budget: budget,
          covered_seq_count: coveredSeqs.length,
          preprocess_tokens: preprocessTokens,
        },
      };
    },
  };
}

export function createRollingSummaryGuardrailsAdapter(options = {}) {
  return createRollingSummaryAdapter({
    ...options,
    name: options.name ?? 'Rolling-Summary + Guardrails',
    readonlyFence: true,
  });
}

export default createRollingSummaryAdapter;
