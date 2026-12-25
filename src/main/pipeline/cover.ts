// 封面工坊：底图（AI 意象 / 分镜图）+ 压字 → cover.png；配置存 cover.json
// 对标号公式：亮色水墨底 + 黄字黑边大字断言句 + 底部落点副题；文字一律代码压印，杜绝 AI 写错字
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoverSpec } from '../../shared/types';
import { loadSettings } from '../store';
import { ffmpegBin, fontFile } from '../binPaths';
import { findCoverTemplate } from '../coverTemplates';
import { drawCoverImage } from './coverDraw';
import { generateImage } from './images';
import { chat, extractJson } from './llm';

export class CoverError extends Error {}

const COVER_FILE = 'cover.png';
const COVER_BG_FILE = 'cover-bg.png';
const SPEC_FILE = 'cover.json';

export function coverPath(dir: string): string {
  const p = join(dir, COVER_FILE);
  return existsSync(p) ? p : '';
}

export function readCoverSpec(dir: string): CoverSpec | null {
  try {
    return JSON.parse(readFileSync(join(dir, SPEC_FILE), 'utf8')) as CoverSpec;
  } catch { return null; }
}

export function saveCoverSpec(dir: string, spec: CoverSpec): void {
  writeFileSync(join(dir, SPEC_FILE), JSON.stringify(spec, null, 2), 'utf8');
}

/** 可当底图的分镜图列表（storyboard.json 里有 image 的条目） */
export function listShotImages(dir: string): { id: string; path: string }[] {
  try {
    const sb = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8')) as
      { shots?: { id: string; image?: string }[] };
    return (sb.shots ?? []).filter(s => s.image && existsSync(s.image))
      .map(s => ({ id: s.id, path: s.image! }));
  } catch { return []; }
}

/** AI 底图：标题 → 具象画面意象（LLM 一句话）→ 拼模板画风 → Seedream */
async function aiBackground(settings: ReturnType<typeof loadSettings>, dir: string, spec: CoverSpec, imageModelId: string): Promise<string> {
  const template = findCoverTemplate(spec.templateId);
  const raw = await chat(settings,
    `给一条国学/人生感悟短视频的封面底图想一个具象画面。\n视频主题：${spec.title.replace(/\n/g, ' ')}\n`
    + `要求：20~30 字，只描述一个具体画面或物件（如"一双攥紧的皱纹老手""半碗溢出的清水"），直译标题的核心意象，`
    + `不要人物面部特写，不要出现文字，只输出画面描述本身。`,
    { system: '你是短视频封面视觉策划，只输出一句画面描述，不解释。', temperature: 0.9, maxTokens: 200, timeoutMs: 120_000 });
  const imagery = raw.replace(/^["'「『]+|["'」』。]+$/g, '').trim().slice(0, 60);
  const bgPath = join(dir, COVER_BG_FILE);
  await generateImage(settings, imageModelId, imagery + template.bgPrompt, bgPath);
  return bgPath;
}

/** 完整生成：底图（AI/分镜）→ 压字 → cover.png，并落 cover.json */
export async function generateCover(dir: string, spec: CoverSpec, imageModelId: string): Promise<string> {
  const settings = loadSettings();
  let bgPath: string;
  if (spec.bgMode === 'shot') {
    const shot = listShotImages(dir).find(s => s.id === spec.shotId);
    if (!shot) throw new CoverError('所选分镜图不存在，请重新选择或改用 AI 底图');
    bgPath = join(dir, COVER_BG_FILE);
    writeFileSync(bgPath, readFileSync(shot.path));
  } else {
    bgPath = await aiBackground(settings, dir, spec, imageModelId);
  }
  const template = findCoverTemplate(spec.templateId);
  const font = fontFile(template.font);
  const out = drawCoverImage({
    ffmpegBin: ffmpegBin(), dir, spec, template, fontPath: font,
    bgName: COVER_BG_FILE,   // 底图恒为 dir 内相对名（shot/AI 两种来源都落同名文件）
  });
  saveCoverSpec(dir, { ...spec, genAt: new Date().toISOString() });
  return out;
}

// —— AI 拟标题（对标公式：主标题=数字+断言 ≤12 字，副题=落点 ≤16 字）——

const TITLE_RULES = `标题公式（源自对标爆款，必须严格遵守）：
1. 主标题 title：完整断言句或数字清单句，≤12 个汉字（可分两行，用 \\n 分隔），一眼知道视频讲什么，命中中年人焦虑（钱/儿女/婚姻/命/心态）。例："人这辈子有四样东西"、"人过中年有四笔账"。
2. 副题 subtitle：落点或安慰句，≤16 个汉字一行。例："你攥得再紧也留不住"、"想明白了日子就好过"。
3. 不出现书名、不出现人名引号、不用问号结尾的纯悬念（封面要断言不要疑问）。`;

export async function suggestCoverTitles(dir: string): Promise<{ title: string; subtitle: string }> {
  const settings = loadSettings();
  const scriptPath = join(dir, 'narration.txt');
  const scriptMdPath = join(dir, 'script.md');
  const script = existsSync(scriptPath) ? readFileSync(scriptPath, 'utf8')
    : existsSync(scriptMdPath) ? readFileSync(scriptMdPath, 'utf8').split('\n').slice(2).join('\n') : '';

  let topic = '';
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as { topic?: string };
    topic = meta.topic ?? '';
  } catch { /* 旧项目无元数据 */ }

  const raw = await chat(settings,
    `根据视频稿件拟封面标题。\n\n【主题】${topic || '（见稿件）'}\n【稿件】\n${script.slice(0, 4000)}\n\n${TITLE_RULES}\n\n`
    + `【输出 JSON 格式】只输出：{"title":"主标题","subtitle":"副题"}`,
    { system: '你是中老年向国学/感悟类短视频的封面标题专家，严格只输出 JSON。', temperature: 0.85, maxTokens: 400, timeoutMs: 120_000 });
  const draft = extractJson<{ title?: string; subtitle?: string }>(raw);
  const title = (draft.title ?? '').replace(/[《》"]/g, '').trim().slice(0, 26);
  const subtitle = (draft.subtitle ?? '').replace(/[《》"]/g, '').trim().slice(0, 32);
  if (!title) throw new CoverError('AI 未返回有效标题');
  return { title, subtitle };
}

/** 管线自动封面：AI 拟标题 + AI 底图 + 压字，一次到位（run.ts 调用，失败由调用方降级） */
export async function autoCover(dir: string, opts: {
  templateId: string; imageModelId: string;
}): Promise<string> {
  const { title, subtitle } = await suggestCoverTitles(dir);
  const spec: CoverSpec = { templateId: opts.templateId, title, subtitle, bgMode: 'ai' };
  return generateCover(dir, spec, opts.imageModelId);
}
