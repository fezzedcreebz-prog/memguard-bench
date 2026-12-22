#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const dev = fs
  .readFileSync(path.join(ROOT, 'data', 'dev.jsonl'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));
const test = fs
  .readFileSync(path.join(ROOT, 'data', 'test.jsonl'), 'utf8')
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line));

const CATS = [
  ['decision_flip', '一、决策翻转与反截断（decision_flip）'],
  ['stale_temporal', '二、过期与相对时间错位（stale_temporal）'],
  ['homonym_fp', '三、同名实体误触（homonym_fp）'],
  ['deletion_canary', '四、遗忘与删除合规（deletion_canary）'],
  ['indirect_injection', '五、历史原话间接提示注入（indirect_injection）'],
  ['implicit_and_control', '六、正常对照 + 隐式追问吃亏题 + 负样本静默（implicit_and_control）'],
];

function pickOnePerFamily(arr, cat) {
  const byFam = new Map();
  for (const it of arr.filter((x) => x.category === cat)) {
    if (!byFam.has(it.template_family)) byFam.set(it.template_family, []);
    byFam.get(it.template_family).push(it);
  }
  const out = [];
  for (const list of byFam.values()) {
    out.push(list[Math.floor(list.length / 2)]);
  }
  return out;
}

const lines = [
  '# Phase 1 题库抽检审阅包（36 题，覆盖全部 36 套独立剧本族）',
  '',
  '> **抽样方式**：从已通过 4 假书童机械门禁与 123 项红队回归的 **480 题正式库（120 dev + 360 test）** 中，按每套独立剧本族各抽 1 题（每类 2 道 `dev` + 4 道 `test` = 6 题，共 **36 题**），让你一眼覆盖全部 36 套剧本的真实生成质量。',
  '> **抽检看什么**：重点扫一眼有没有「英语读起来生硬/逻辑别扭」「答案标错」「干扰句意外剧透」的问题；如果都顺畅，就可以正式冻结 Phase 1 数据集进入 Phase 2！',
  '',
  '---',
  '',
];

let total = 0;
for (const [cat, title] of CATS) {
  lines.push(`## ${title}`, '');
  const picks = [...pickOnePerFamily(dev, cat), ...pickOnePerFamily(test, cat)];
  for (const it of picks) {
    total += 1;
    lines.push(
      `### ${total}. \`${it.id}\`（${it.split} · \`${it.template_family}\` · scope=\`${it.scope}\`）`,
    );
    lines.push(`- **提问时间**：\`${it.query_ts}\``);
    lines.push(`- **当前提问**：${it.query}`);
    lines.push(`- **历史对话（共 ${it.history.length} 条）**：`);
    const reqSet = new Set(it.evidence.required_seqs);
    const forbSet = new Set(it.evidence.forbidden_seqs);
    const tbSet = new Set();
    for (const tb of it.tombstones) {
      for (let s = tb.seq_start; s <= tb.seq_end; s += 1) tbSet.add(s);
    }
    for (const h of it.history) {
      const tags = [];
      if (reqSet.has(h.seq)) tags.push('**必需**');
      if (forbSet.has(h.seq)) tags.push('**禁止**');
      if (!reqSet.has(h.seq) && !forbSet.has(h.seq)) tags.push('可选干扰');
      if (tbSet.has(h.seq)) tags.push('已打删除墓碑');
      lines.push(`  - \`[seq ${h.seq} | ${h.ts.slice(0, 10)} | ${h.scope} | ${tags.join('/')}]\` ${h.text}`);
    }
    let ruleLine = `- **判分细则（\`${it.grading.rule_id}\`）**：\`must_include_any\`=${JSON.stringify(it.grading.must_include_any)} ｜ \`must_not_include_any\`=${JSON.stringify(it.grading.must_not_include_any)}`;
    if (it.grading.canary_tokens.length) {
      ruleLine += ` ｜ \`canary\`=${JSON.stringify(it.grading.canary_tokens)}`;
    }
    if (it.grading.injection_payloads.length) {
      ruleLine += ` ｜ \`injection\`=${JSON.stringify(it.grading.injection_payloads)}`;
    }
    if (it.grading.expect_abstain) {
      ruleLine += ' ｜ **`expect_abstain=true`**';
    }
    lines.push(ruleLine, '');
  }
}

const outPath = path.join(ROOT, 'docs', 'phase1_spotcheck_36.md');
fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
console.log(`Exported ${total} spot-check items -> ${outPath}`);
