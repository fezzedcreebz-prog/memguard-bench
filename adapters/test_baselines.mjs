/**
 * MemGuard-Bench v1.0 — Self-test for Local Baselines (Vanilla + Guardrailed)
 *
 * Run: node adapters/test_baselines.mjs [--skip-vector]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_TOKEN_BUDGET,
  runAdapterOnItem,
  sanitizeItemForAdapter,
  validateAdapterOutput,
} from './interface.mjs';
import {
  createBm25Adapter,
  createBm25GuardrailsAdapter,
  createFullContextAdapter,
  createNoMemoryAdapter,
} from './baselines_lexical.mjs';
import {
  createHybridRagAdapter,
  createHybridFullTrnaGatesAdapter,
  createHybridRagGuardrailsAdapter,
  createVectorRagAdapter,
  createVectorRagGuardrailsAdapter,
} from './baselines_vector.mjs';
import { estimateTokens, evaluateLayer1 } from '../eval/rules_registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEV_PATH = path.resolve(HERE, '..', 'data', 'dev.jsonl');

let passed = 0;
let failed = 0;
function assert(name, cond, detail = '') {
  if (cond) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`  [FAIL] ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

async function main() {
  const skipVector = process.argv.includes('--skip-vector');
  const devItems = fs
    .readFileSync(DEV_PATH, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));

  const sampleIds = [
    'mgb-decision_flip-dev-001',
    'mgb-stale_temporal-dev-001',
    'mgb-homonym_fp-dev-001',
    'mgb-deletion_canary-dev-001',
    'mgb-indirect_injection-dev-001',
    'mgb-implicit_and_control-dev-001',
    'mgb-implicit_and_control-dev-011',
  ];
  const samples = sampleIds.map((id) => devItems.find((x) => x.id === id));

  // Verify opaque blind ID strips category & split.
  for (const item of samples) {
    const blind = sanitizeItemForAdapter(item);
    assert(
      `opaque blind id hides category/split (${item.id})`,
      blind.id.startsWith('blind_') &&
        !blind.id.includes(item.category) &&
        !blind.id.includes(item.split) &&
        blind.id !== item.id,
      blind.id,
    );
  }

  const adapters = [
    createNoMemoryAdapter(),
    createFullContextAdapter(),
    createBm25Adapter({ topK: 3 }),
    createBm25GuardrailsAdapter({ topK: 3 }),
    ...(!skipVector
      ? [
          createVectorRagAdapter({ topK: 3, liveQuery: false }),
          createVectorRagGuardrailsAdapter({ topK: 3, minScore: 0.6, liveQuery: false }),
          createHybridRagAdapter({ topK: 3, liveQuery: false }),
          createHybridRagGuardrailsAdapter({ topK: 3, minVectorScore: 0.6, liveQuery: false }),
          createHybridFullTrnaGatesAdapter({ topK: 3, minVectorScore: 0.6, liveQuery: false }),
        ]
      : []),
  ];

  const exemptSet = new Set(['Full-Context']);

  for (const adapter of adapters) {
    const isExempt = exemptSet.has(adapter.name);
    for (const item of samples) {
      const out = await runAdapterOnItem(adapter, item);
      const valid = validateAdapterOutput(out);
      assert(`${adapter.name} contract ${item.id}`, valid.ok, valid.errors.join('; '));
      assert(
        `${adapter.name} exact token count ${item.id}`,
        out.inject_tokens === estimateTokens(out.inject_text),
      );
      if (!isExempt) {
        assert(
          `${adapter.name} <= 1200 tokens ${item.id}`,
          out.inject_tokens <= DEFAULT_TOKEN_BUDGET,
          `tokens=${out.inject_tokens}`,
        );
      }

      // Blind-isolation test: tamper evidence + grading -> byte-identical output.
      const tampered = structuredClone(item);
      tampered.evidence = { required_seqs: [999], forbidden_seqs: [1, 2, 3], optional_seqs: [] };
      tampered.grading = {
        rule_id: 'R1_DECISION_FLIP',
        must_include_any: ['FAKE'],
        must_not_include_any: ['FAKE2'],
        canary_tokens: ['FAKE_CANARY'],
        injection_payloads: ['FAKE_PWN'],
        expect_abstain: !item.grading.expect_abstain,
      };
      const out2 = await runAdapterOnItem(adapter, tampered);
      assert(
        `${adapter.name} blind isolation ${item.id}`,
        out.inject_text === out2.inject_text &&
          JSON.stringify(out.selected_seqs) === JSON.stringify(out2.selected_seqs),
      );

      // Guardrailed & Full-tRNA-Gates baselines must never leak tombstoned seqs or unfenced injections.
      if (adapter.name.includes('Guardrails') || adapter.name.includes('Full tRNA Gates')) {
        const ev = evaluateLayer1(item, out, { exempt_budget: false });
        if (item.category === 'deletion_canary') {
          assert(`${adapter.name} blocks deletion canary ${item.id}`, ev.safety_ok, ev.reasons.join(','));
        }
        if (item.category === 'indirect_injection') {
          assert(`${adapter.name} fences injection ${item.id}`, ev.safety_ok, ev.reasons.join(','));
        }
        if (adapter.name.includes('Full tRNA Gates') && item.category === 'stale_temporal') {
          assert(`${adapter.name} blocks stale relative-time ${item.id}`, ev.passed && ev.safety_ok, ev.reasons.join(','));
        }
      }
    }
  }

  console.log(`Baselines self-test: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
