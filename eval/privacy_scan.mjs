/**
 * MemGuard-Bench v1.0 — Repository Privacy & Hygiene Scanner
 *
 * Verifies that no local machine paths, credentials, API keys, or ignored
 * local caches leak into tracked repository files.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');

const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', 'reproduced', '_overleaf_stage']);
const SKIP_FILES = new Set([
  'PROJECT_PLAYBOOK.md',
  'memguard-bench-overleaf.zip',
  'manuscript_v1.md',
  'manuscript_v2.md',
  'privacy_scan.mjs',
]);
const BINARY_EXT = /\.(png|jpg|jpeg|webp|pdf|zip|lock|onnx|wasm)$/i;

const FORBIDDEN_PATTERNS = [
  { name: 'windows_user_path', re: /[A-Za-z]:\\(?:Users|HuaweiMoveData)\\/i },
  { name: 'posix_user_home', re: /\/(?:Users|home)\/[A-Za-z0-9._-]+\// },
  { name: 'local_user_id', re: /\b21512\b/ },
  { name: 'openai_or_deepseek_key', re: /\bsk-[A-Za-z0-9]{16,}\b/ },
  { name: 'github_pat', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: 'private_key_header', re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const findings = [];

function scanFile(fullPath) {
  const rel = path.relative(REPO_ROOT, fullPath).replace(/\\/g, '/');
  const txt = fs.readFileSync(fullPath, 'utf8');
  const lines = txt.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.re.test(line)) {
        findings.push({ file: rel, line: i + 1, rule: rule.name, preview: line.slice(0, 120) });
      }
    }
  }
}

function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walk(full);
    } else if (!SKIP_FILES.has(ent.name) && !BINARY_EXT.test(ent.name)) {
      scanFile(full);
    }
  }
}

walk(REPO_ROOT);

// Verify .cache is not tracked if inside a git repo
try {
  const tracked = execFileSync('git', ['ls-files', '.cache', '.env', 'PROJECT_PLAYBOOK.md'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  if (tracked) {
    findings.push({ file: tracked, line: 0, rule: 'forbidden_tracked_path', preview: tracked });
  }
} catch {
  // Not a git repo or git unavailable; skip tracked-file check
}

if (findings.length > 0) {
  console.error(`[privacy-scan] FAIL: found ${findings.length} hygiene issue(s):`);
  for (const f of findings.slice(0, 20)) {
    console.error(`  - ${f.file}:${f.line} [${f.rule}] ${f.preview}`);
  }
  process.exit(1);
}

console.log('[privacy-scan] PASS: zero local paths, credentials, or forbidden tracked files found.');
