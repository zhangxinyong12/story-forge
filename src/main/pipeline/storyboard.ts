// 分镜：先音频后画面——按字幕 cue 时间切镜，LLM 生成逐镜画面描述，规则兜底
// 原则：先音频后画面——按真实转写时间切镜，不按字数均分
import type { SubtitleCue, Shot } from '../../shared/types';
import { chat, extractJson, LlmError } from './llm';
import type { Settings } from '../../shared/types';
import { buildStoryboardPrompt } from '../templates';

const TARGET_SHOT_SEC = 9;

/** 按目标镜长把字幕时间轴切成 N 镜，边界吸附到最近的句首 */
export function splitShots(cues: SubtitleCue[], duration: number, targetCount: number): { start: number; end: number }[] {
  const n = Math.max(2, Math.min(14, targetCount));
  const starts = cues.map(c => c.start);
  const bounds: number[] = [0];
  for (let k = 1; k < n; k++) {
    const target = duration * k / n;
    let best = starts[0] ?? target;
    for (const s of starts) if (Math.abs(s - target) < Math.abs(best - target)) best = s;
    if (best > bounds[bounds.length - 1] + 1.5) bounds.push(best);
  }
  bounds.push(duration);
  const out: { start: number; end: number }[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const end = i === bounds.length - 2 ? duration : bounds[i + 1];
    if (end - bounds[i] >= 2.5) out.push({ start: bounds[i], end });
  }
  const last = out[out.length - 1];
  last.end = Math.max(last.end, duration); // 末镜必须覆盖完整音频
  return out;
}

function anchorAt(cues: SubtitleCue[], start: number, end: number): string {
  const parts = cues.filter(c => c.end > start + 0.01 && c.start < end - 0.01).map(c => c.text);
  const text = parts.join('');
  return text.slice(0, 42) || '（无文本）';
}

/** 逐镜画面描述：优先 LLM，失败则退回「用 anchor 当画面」的规则兜底 */
export async function buildShots(
  settings: Settings, script: string, cues: SubtitleCue[], duration: number, stylePrompt: string,
  onLog?: (s: string) => void,
): Promise<Shot[]> {
  const targetCount = Math.max(3, Math.min(12, Math.round(duration / TARGET_SHOT_SEC)));
  const ranges = splitShots(cues, duration, targetCount);

  let visuals: string[] = [];
  try {
    onLog?.('正在生成分镜画面描述…');
    const raw = await chat(settings, buildStoryboardPrompt(script, ranges.length), {
      system: '你是专业短视频分镜师，严格按要求输出 JSON，不输出多余文字。',
      temperature: 0.7, maxTokens: 4000, timeoutMs: 180_000,
    });
    const parsed = extractJson<{ shots: { anchor?: string; visual?: string }[] }>(raw);
    if (Array.isArray(parsed.shots)) {
      visuals = parsed.shots.map(s => (s.visual ?? '').trim()).filter(Boolean);
    }
  } catch (e) {
    onLog?.(`画面描述走规则兜底（${e instanceof LlmError ? e.message : '解析失败'}）`);
  }

  return ranges.map((r, i) => ({
    id: `S${String(i + 1).padStart(3, '0')}`,
    anchor: anchorAt(cues, r.start, r.end),
    visual: visuals[i] ?? anchorAt(cues, r.start, r.end),
    start: r.start,
    end: r.end,
  })).map(s => ({ ...s, visual: s.visual + stylePrompt }));
}
