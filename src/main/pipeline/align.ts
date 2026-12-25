// 本地语音转写（Coli / sherpa-onnx）+ 原文↔转写逐字对齐
// 音文核对规则：字幕文字永远取定稿原文，ASR 只供时间戳
import { spawn } from 'node:child_process';
import { nodeCli, coliCliPath } from '../binPaths';

export interface ColiResult {
  text: string;
  tokens: string[];
  timestamps: number[];
  duration: number;
}

/** 运行 Coli 本地识别，返回带逐字时间戳的结果（模型首次使用会自动下载） */
export function transcribe(audioPath: string, onLog?: (s: string) => void): Promise<ColiResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeCli(),
      [coliCliPath(), 'asr', '-j', '--model', 'sensevoice', '--language', 'zh', audioPath],
      { env: { ...process.env }, windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => {
      err += d;
      const line = String(d).trim();
      if (line && onLog && /download|%|model/i.test(line)) onLog(line.slice(0, 120));
    });
    child.on('error', e => reject(new Error(`Coli 启动失败（需内置 node.exe 或系统 Node.js）：${e.message}`)));
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`Coli 识别失败（exit ${code}）：${err.slice(-300)}`));
      try {
        const j = JSON.parse(out) as ColiResult;
        if (!Array.isArray(j.tokens) || !j.tokens.length) return reject(new Error('Coli 未返回有效转写'));
        resolve(j);
      } catch {
        reject(new Error('Coli 输出解析失败：' + out.slice(0, 200)));
      }
    });
  });
}

const PUNCT = new Set([...'，。！？；：、\u201C\u201D\u2018\u2019（）《》〈〉【】—…·,.!?;:']);
export { PUNCT };

/** 去掉文本中的标点与空白 */
export function contentChars(text: string): string[] {
  return [...text].filter(c => !PUNCT.has(c) && !/\s/.test(c));
}

/**
 * 字符锚点对齐：原文↔转写只信「字符相等」的锚点，其余位置在锚点之间线性插值。
 * 旧算法逐字无条件推进双指针、不校验字符——ASR 把「两千五百年」转成「2500」（5 字变 4 token）
 * 或同音错字后，错位会一路带偏到底（实测整条字幕时间轴漂移、尾部 token 剩余）。
 * 前瞻窗口 W 内找相等字符，可同时容住 ASR 漏字/多字（数字归一场景）与同音替换
 * （错字不锚定即可，由前后锚点插值，不污染指针）；锚点占比过低才判定音文不匹配。
 */
export function alignOriginal(original: string, coli: ColiResult): number[] {
  const content = [...original].filter(c => !PUNCT.has(c) && !/\s/.test(c));
  const total = content.length;
  if (!total) throw new Error('原文没有有效字符');

  const tokens = coli.tokens;
  const stamps = coli.timestamps.length === tokens.length
    ? coli.timestamps
    : tokens.map((_, i) => coli.duration * i / tokens.length);

  const WINDOW = 6;
  const anchorOf = new Array<number>(total).fill(-1);   // 内容字下标 → 命中 token 下标；-1 = 未锚定
  let j = 0;
  for (let i = 0; i < total; i++) {
    while (j < tokens.length && PUNCT.has(tokens[j])) j++;
    if (j >= tokens.length) break;
    let hit = tokens[j] === content[i] ? j : -1;
    for (let k = j + 1; hit < 0 && k <= Math.min(j + WINDOW, tokens.length - 1); k++)
      if (tokens[k] === content[i]) hit = k;
    if (hit >= 0) { anchorOf[i] = hit; j = hit + 1; }
  }

  const anchored = anchorOf.filter(a => a >= 0).length;
  if (anchored < total * 0.6)
    throw new Error(`音文对齐失败：原文有效字 ${total}，仅锚定 ${anchored}（音频与稿件可能不匹配）`);

  const times = new Array<number>(total);
  for (let i = 0; i < total; i++) times[i] = anchorOf[i] >= 0 ? stamps[anchorOf[i]] : NaN;
  // 中间未知区在左右锚点间线性均分
  let prevI = -1;
  for (let i = 0; i < total; i++) {
    if (Number.isNaN(times[i])) continue;
    if (prevI >= 0 && i - prevI > 1) {
      const t0 = times[prevI], gap = times[i] - t0;
      for (let k = prevI + 1; k < i; k++) times[k] = t0 + gap * (k - prevI) / (i - prevI);
    }
    prevI = i;
  }
  // 首锚前回推、尾锚后外推（0.14s/字，与旧逻辑一致）
  const firstI = times.findIndex(t => !Number.isNaN(t));
  for (let k = firstI - 1; k >= 0; k--) times[k] = Math.max(0, times[k + 1] - 0.14);
  let lastI = firstI;
  for (let i = total - 1; i >= 0; i--) if (!Number.isNaN(times[i])) { lastI = i; break; }
  for (let k = lastI + 1; k < total; k++) times[k] = Math.min(coli.duration, times[k - 1] + 0.14);
  return times;
}
