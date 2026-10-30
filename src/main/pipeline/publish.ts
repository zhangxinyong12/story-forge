// 发布文案包：按平台按需生成发布用标题/正文/标签（LLM 一次调用产 JSON，存项目目录 publish.json）
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PlatformDef, PublishKit, Settings } from '../../shared/types';
import { chat, extractJson } from './llm';

/** 主进程侧平台规格：在 PlatformDef（UI 展示）之上补充生成规则与 JSON 字段映射 */
interface PlatformSpec extends PlatformDef {
  rules: string;                                    // 该平台的文风与长度硬规则
  fields: { label: string; limit: number; key: 'title' | 'body' }[];
  altsCount: number;                                // 备选标题个数（0 = 不出）
}

export const PLATFORMS: PlatformSpec[] = [
  {
    id: 'douyin', name: '抖音', icon: '🎵',
    tip: '整段粘贴到发布页「作品描述」框，# 话题自动识别；文案超 55 字会在主页折叠，前置 55 字最关键。',
    rules: '抖音发布无独立标题，文案即标题。body = 抖音作品描述：开头一句强钩子，正文 90~150 字，结尾另起一行放 4~5 个 # 话题（如 #明朝那些事，嵌在 body 里）。title 填去掉话题后的钩子句。tags 返回这 4~5 个话题的纯文字（不带#）。alts 给 3 个不同角度的钩子式备选标题（各 ≤25 字）。',
    fields: [{ label: '文案 + 话题（一段粘贴）', limit: 1000, key: 'body' }],
    weighted: false, tagsMax: 0, altsCount: 3,
  },
  {
    id: 'xhs', name: '小红书', icon: '📕',
    tip: '标题单独填「标题」框（限 20 字）；正文粘贴到笔记正文；话题最多选 10 个，已按热度排序。',
    rules: '小红书笔记。title ≤20 字，带 1 个 emoji，悬念感强。body = 笔记风正文 ≤800 字：口语化、多分段、适度用 emoji 与 ✅⚠️👉 符号、结尾一句互动提问；正文里不要放 # 话题。tags 恰好 6~8 个，按热度排序（纯文字不带#）。alts 3 个备选标题（各 ≤20 字）。',
    fields: [{ label: '标题（≤20 字）', limit: 20, key: 'title' }, { label: '正文', limit: 1000, key: 'body' }],
    weighted: false, tagsMax: 10, altsCount: 3,
  },
  {
    id: 'sph', name: '视频号', icon: '▶️',
    tip: '粘贴到「标题和描述」输入框即可，# 话题自动识别；微信生态建议保持简短，前两行最重要。',
    rules: '微信视频号。body = 标题和描述一段话：40~80 字，克制、不标题党，结尾放 2~3 个 # 话题（嵌在 body 里）。title 填 body 的首句。tags 返回空数组。alts 返回空数组。',
    fields: [{ label: '标题和描述', limit: 1000, key: 'body' }],
    weighted: false, tagsMax: 0, altsCount: 0,
  },
  {
    id: 'bili', name: 'B站', icon: '📺',
    tip: '标题填「标题」框（限 80 字）；简介粘贴到「简介」框；标签逐个添加（≤10 个）。',
    rules: 'B站投稿。title ≤30 字的问题式或数字式标题（如「一条考核线如何撬动大明官场？」）。body = 简介 150~250 字：讲清视频内容与看点，结尾附一行参考资料（如适用）。tags 4~6 个（纯文字）。alts 3 个备选标题（各 ≤30 字）。',
    fields: [{ label: '标题（≤80 字）', limit: 80, key: 'title' }, { label: '简介', limit: 2000, key: 'body' }],
    weighted: false, tagsMax: 10, altsCount: 3,
  },
  {
    id: 'x', name: 'X(推特)', icon: '𝕏',
    tip: '中文与全角符号按 2 字符计重；免费账号单条上限 280 字符，已留出余量，超限请改线程。',
    rules: 'X（推特）单条推文。body = 一段成文，结尾带 1~2 个 # 话题（嵌在 body 里）。中文与全角标点按 2 字符计重，总权重必须 ≤270（即正文含话题约 130 个汉字以内）。title 填空字符串。tags 返回空数组。alts 返回空数组。',
    fields: [{ label: '推文（含话题）', limit: 280, key: 'body' }],
    weighted: true, tagsMax: 0, altsCount: 0,
  },
  {
    id: 'youtube', name: 'YouTube', icon: '🎬',
    tip: '标题填「标题」框；说明粘贴到「说明」框；标签逐个添加（≤15 个，超出全部失效）。',
    rules: 'YouTube 视频。title ≤60 字符，数字式或问题式，可用「｜」分隔副题。body = 说明 100~200 字，结尾空一行后放一行 3 个 #hashtag。tags 4~6 个标签（可中英混合）。alts 2 个备选标题。',
    fields: [{ label: '标题（≤100 字符）', limit: 100, key: 'title' }, { label: '说明', limit: 5000, key: 'body' }],
    weighted: false, tagsMax: 15, altsCount: 2,
  },
];

export function findPlatform(id: string): PlatformSpec | undefined {
  return PLATFORMS.find(p => p.id === id);
}

/** X/Twitter 字符权重：CJK 与全角按 2 计 */
export function weightedLen(text: string, weighted: boolean): number {
  if (!weighted) return [...text].length;
  let n = 0;
  for (const ch of text) n += ch.codePointAt(0)! > 127 ? 2 : 1;
  return n;
}

function publishPath(dir: string): string {
  return join(dir, 'publish.json');
}

export function readPublish(dir: string): Record<string, PublishKit> {
  try {
    return JSON.parse(readFileSync(publishPath(dir), 'utf8')) as Record<string, PublishKit>;
  } catch { return {}; }
}

function writePublish(dir: string, kits: Record<string, PublishKit>): void {
  writeFileSync(publishPath(dir), JSON.stringify(kits, null, 2), 'utf8');
}

interface DraftJson { title?: string; body?: string; tags?: string[]; alts?: string[] }

/** 单平台生成：LLM → JSON → 组装 → 长度校验（超限重试一次）→ 落盘 */
export async function generatePublishKit(settings: Settings, dir: string, platformId: string): Promise<PublishKit> {
  const spec = findPlatform(platformId);
  if (!spec) throw new Error(`未知平台：${platformId}`);

  // 稿源：优先纯稿 narration.txt；主题/时长取 project.json
  const scriptPath = join(dir, 'narration.txt');
  const scriptMdPath = join(dir, 'script.md');
  const script = existsSync(scriptPath) ? readFileSync(scriptPath, 'utf8')
    : existsSync(scriptMdPath) ? readFileSync(scriptMdPath, 'utf8').split('\n').slice(2).join('\n') : '';
  if (!script.trim()) throw new Error('项目目录缺少稿件（narration.txt / script.md），无法生成文案');

  let topic = '';
  let duration = 0;
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as { topic?: string; duration?: number };
    topic = meta.topic ?? '';
    duration = meta.duration ?? 0;
  } catch { /* 旧项目无元数据，忽略 */ }

  const userPrompt = [
    `【视频稿件】\n${script.slice(0, 6000)}`,
    `【视频信息】主题：${topic || '（见稿件）'}；时长：${duration ? `${Math.round(duration)} 秒` : '未知'}`,
    `【目标平台】${spec.name}`,
    `【平台规则】${spec.rules}`,
    '【输出 JSON 格式】只输出如下结构的 JSON：\n{"title":"独立标题","body":"正文（按平台规则嵌话题）","tags":["话题纯文字"],"alts":["备选标题"]}',
    `tags 元素不带 # 号；无标题的平台 title 按平台规则填；不需要的数组返回 []。`,
  ].join('\n\n');

  const buildKit = (draft: DraftJson): PublishKit => ({
    platformId: spec.id,
    genAt: new Date().toISOString(),
    texts: spec.fields.map(f => (f.key === 'title' ? (draft.title ?? '') : (draft.body ?? '')).trim()),
    tags: (draft.tags ?? []).map(t => t.replace(/^#/, '').trim()).filter(Boolean).slice(0, spec.tagsMax || 6),
    alts: (draft.alts ?? []).map(a => a.trim()).filter(Boolean).slice(0, Math.max(spec.altsCount, 0)),
  });

  const overLimit = (kit: PublishKit): string[] => {
    const bad: string[] = [];
    spec.fields.forEach((f, i) => {
      const n = weightedLen(kit.texts[i] ?? '', spec.weighted);
      if (n > f.limit) bad.push(`${f.label} ${n}/${f.limit}`);
    });
    return bad;
  };

  const opts = { temperature: 0.85, maxTokens: 2500, timeoutMs: 180_000 } as const;
  const system = '你是全平台短视频发布文案专家，熟悉各平台发布规范与推荐算法偏好。严格只输出 JSON，不输出多余文字。所有文字面向中文读者。';
  let kit = buildKit(extractJson<DraftJson>(await chat(settings, userPrompt, { system, ...opts })));

  const bad = overLimit(kit);
  if (bad.length) {
    const retry = extractJson<DraftJson>(await chat(settings,
      `${userPrompt}\n\n【上一版超限，必须压缩后重新输出】超限字段：${bad.join('；')}。请压缩内容并重新只输出 JSON。`,
      { system, ...opts }));
    const kit2 = buildKit(retry);
    if (overLimit(kit2).length === 0) kit = kit2;
    // 重试仍超限则保留初版（渲染层有红色计数提示，用户可自行删改）
  }

  const kits = readPublish(dir);
  kits[spec.id] = kit;
  writePublish(dir, kits);
  return kit;
}

/** 保存用户编辑过的文案（渲染层防抖调用） */
export function savePublishKit(dir: string, kit: PublishKit): void {
  const kits = readPublish(dir);
  kits[kit.platformId] = kit;
  writePublish(dir, kits);
}
