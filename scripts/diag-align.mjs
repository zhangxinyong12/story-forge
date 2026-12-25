// 字幕对齐诊断：coli ASR → 复刻「字符锚点对齐」（align.ts 新算法）→ 量化锚点率与插值区间
// 用法：node scripts/diag-align.mjs <项目目录>   （目录内需有 narration.mp3 / narration.txt）
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('用法: node scripts/diag-align.mjs <项目目录>'); process.exit(1); }
const audio = join(dir, 'narration.mp3');
const orig = readFileSync(join(dir, 'narration.txt'), 'utf8');

const r = spawnSync('node',
  [join('node_modules', '@marswave', 'coli', 'distribution', 'source', 'cli.js'),
   'asr', '-j', '--model', 'sensevoice', '--language', 'zh', audio],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 600_000 });
if (r.status !== 0) { console.error('coli 失败:', (r.stderr || '').slice(-400)); process.exit(1); }
const coli = JSON.parse(r.stdout);
const { tokens, timestamps } = coli;
console.log(`ASR tokens=${tokens.length} timestamps=${timestamps?.length} duration=${coli.duration?.toFixed(1)}s`);

const PUNCT = new Set([...'，。！？；：、\u201C\u201D\u2018\u2019（）《》〈〉【】—…·,.!?;:']);
const content = [...orig].filter(c => !PUNCT.has(c) && !/\s/.test(c));
const stamps = timestamps?.length === tokens.length ? timestamps : tokens.map((_, i) => coli.duration * i / tokens.length);

// 复刻 alignOriginal：字符锚点 + 前瞻窗口
const WINDOW = 6;
const anchorOf = new Array(content.length).fill(-1);
let j = 0;
for (let i = 0; i < content.length; i++) {
  while (j < tokens.length && PUNCT.has(tokens[j])) j++;
  if (j >= tokens.length) break;
  let hit = tokens[j] === content[i] ? j : -1;
  for (let k = j + 1; hit < 0 && k <= Math.min(j + WINDOW, tokens.length - 1); k++)
    if (tokens[k] === content[i]) hit = k;
  if (hit >= 0) { anchorOf[i] = hit; j = hit + 1; }
}
const anchored = anchorOf.filter(a => a >= 0).length;
console.log(`\n内容字=${content.length} 锚定=${anchored} 锚定率=${(anchored / content.length * 100).toFixed(1)}%  (守卫线 60%)`);
const remaining = tokens.length - 1 - Math.max(...anchorOf.filter(a => a >= 0));
console.log(`尾部未消耗 token: ${remaining}`);

const times = anchorOf.map(a => a >= 0 ? stamps[a] : NaN);
// 未锚定区段统计
let runs = [], start = -1;
for (let i = 0; i <= times.length; i++) {
  const unknown = i === times.length || Number.isNaN(times[i]);
  if (unknown && start < 0) start = i;
  if (!unknown && start >= 0) { runs.push([start, i - 1]); start = -1; }
}
console.log(`插值区段: ${runs.length} 个, 最长 ${Math.max(0, ...runs.map(([a, b]) => b - a + 1))} 字`);
runs.slice(0, 12).forEach(([a, b]) =>
  console.log(`  [${a}..${b}] 「${content.slice(a, b + 1).join('')}」 上下文:${content.slice(Math.max(0, a - 10), b + 11).join('')}`));

// 锚点时间单调性
let bad = 0;
let prev = -1;
for (let i = 0; i < times.length; i++) {
  if (Number.isNaN(times[i])) continue;
  if (times[i] < prev) bad++;
  prev = times[i];
}
console.log(`\n锚点时间回退: ${bad} 处`);
console.log('抽样:', times.filter((_, k) => k % 40 === 0).map((t, n) => `${n * 40}:${t?.toFixed(1)}`).join(' '));
