// 字幕构建：文字取定稿原文（ASR 只供时间戳），按标点自然分句
import type { SubtitleCue } from '../../shared/types';
import { alignOriginal, PUNCT, contentChars, type ColiResult } from './align';

const SENT_END = new Set([...'。！？；…']);
const SOFT_END = new Set([...'，、：']);

function timecode(sec: number): string {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms % 3600000 / 60000),
    s = Math.floor(ms % 60000 / 1000), r = ms % 1000;
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)},${p(r, 3)}`;
}

export interface SubtitleTrack { cues: SubtitleCue[]; srt: string }

/** 生成纠错后的字幕轨：文字=原文，时间=逐字对齐；句号必断、逗号≥6字断、超20字硬断 */
export function buildSubtitles(original: string, coli: ColiResult): SubtitleTrack {
  const text = [...original].filter(c => !/\s/.test(c)).join('');
  const charTime = alignOriginal(text, coli);

  // 收集每个有效字符在 text 中的下标
  const contentIndex: number[] = [];
  for (let i = 0; i < text.length; i++) if (!PUNCT.has(text[i])) contentIndex.push(i);
  const timeOfPos = (pos: number): number => charTime[contentIndex.indexOf(pos)] ?? 0;

  // 分句：记录 (起始有效字下标, 结束原文下标)
  const groups: { first: number; last: number }[] = [];
  let buf: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (PUNCT.has(ch)) {
      if (buf.length && (SENT_END.has(ch) || (SOFT_END.has(ch) && buf.length >= 6)))
        { groups.push({ first: buf[0], last: i }); buf = []; }
      continue;
    }
    buf.push(i);
    if (buf.length >= 20) { groups.push({ first: buf[0], last: i }); buf = []; }
  }
  if (buf.length) groups.push({ first: buf[0], last: buf[buf.length - 1] });

  const duration = coli.duration;
  const cues: SubtitleCue[] = groups.map((g, n) => {
    // 句首前导标点（如《、"）属于本句可见文本；句号/逗号是收组标点，跨句吞入会污染上一句结尾
    let first = g.first;
    while (first > 0 && PUNCT.has(text[first - 1]) && !SENT_END.has(text[first - 1]) && !SOFT_END.has(text[first - 1])) first--;
    const line = text.slice(first, g.last + 1).trim();
    const start = n === 0 ? 0 : Math.max(0, timeOfPos(g.first) - 0.05);
    const end = n === groups.length - 1
      ? duration
      : Math.max(start + 0.3, timeOfPos(groups[n + 1].first) - 0.06);
    return { start, end, text: line };
  });

  const srt = cues.map((c, i) =>
    `${i + 1}\n${timecode(c.start)} --> ${timecode(c.end)}\n${c.text}\n`).join('\n');
  return { cues, srt };
}

export { contentChars };
