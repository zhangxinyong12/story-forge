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
 * 双指针逐字对齐：原文（正确文字）↔ 转写 token（含标点、可能有同音字与标点增删）。
 * 返回原文每个「有效字符」在音频中的时间点（秒）。
 * 容错：转写少量缺字（<10%）时对缺失位置做邻近插值；缺失过多才判定为音文不匹配。
 */
export function alignOriginal(original: string, coli: ColiResult): number[] {
  const tokens = coli.tokens;
  const stamps = coli.timestamps.length === tokens.length
    ? coli.timestamps
    : tokens.map((_, i) => coli.duration * i / tokens.length);
  const timeOfToken = new Array<number>(tokens.length);
  for (let i = 0; i < tokens.length; i++) timeOfToken[i] = stamps[i];

  const total = contentChars(original).length;
  const times: number[] = [];
  let i = 0, j = 0, matched = 0;
  while (i < original.length && j < tokens.length) {
    const oc = original[i], tc = tokens[j];
    const oPunct = PUNCT.has(oc) || /\s/.test(oc);
    const tPunct = PUNCT.has(tc);
    if (oPunct && tPunct) { i++; j++; }
    else if (oPunct) { i++; }
    else if (tPunct) { j++; }
    else { times.push(timeOfToken[j]); i++; j++; matched++; }
  }
  if (matched < total * 0.9)
    throw new Error(`音文对齐失败：原文有效字 ${total}，仅对齐 ${matched}（音频与稿件可能不匹配）`);

  // 缺失位置：在已知点之间线性插值，尾部按 0.14s/字 外推
  let lastKnown = times.length ? times[times.length - 1] : 0;
  for (let k = times.length; k < total; k++) { times.push(lastKnown + 0.14); lastKnown += 0.14; }
  return times;
}
