// 豆包语音大模型 V3 双向流式 WebSocket 客户端
// 协议：wss://openspeech.bytedance.com/api/v3/tts/bidirection
// 二进制帧：4 字节头 [version|hdrSize][messageType|flags][serial|compress][reserved]
import WebSocket from 'ws';
import { gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { ffmpegBin } from '../binPaths';

export const TTS_URL = 'wss://openspeech.bytedance.com/api/v3/tts/bidirection';
const CONNECTION_EVENTS = new Set([1, 2, 50, 51, 52]);

export class TtsError extends Error {}

export interface TtsProfile {
  speaker: string;
  resourceId: string;
  model?: string | null;
  speechRate?: number;
  loudnessRate?: number;
}

// —— 组帧（对应 py pack）——
function pack(event: number, body: object, sessionId = ''): Buffer {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  const head = Buffer.from([0x11, 0x14, 0x10, 0x00]);
  const ev = Buffer.alloc(4); ev.writeUInt32BE(event);
  let mid = Buffer.alloc(0);
  if (!CONNECTION_EVENTS.has(event)) {
    const s = Buffer.from(sessionId, 'utf8');
    const sl = Buffer.alloc(4); sl.writeUInt32BE(s.length);
    mid = Buffer.concat([sl, s]);
  }
  const pl = Buffer.alloc(4); pl.writeUInt32BE(payload.length);
  return Buffer.concat([head, ev, mid, pl, payload]);
}

// —— 解帧（对应 py unpack）——
interface Message { kind: number; event: number; sessionId: string; payload: Buffer }

function unpack(frame: Buffer): Message {
  if (frame.length < 4 || frame[0] >> 4 !== 1) throw new TtsError('Invalid TTS binary frame');
  const headerSize = (frame[0] & 15) * 4;
  const kind = frame[1] >> 4, flags = frame[1] & 15, compression = frame[2] & 15;
  if (headerSize < 4 || headerSize > frame.length || ![9, 11, 15].includes(kind))
    throw new TtsError('Unsupported TTS frame header');
  let offset = headerSize;
  const take = (size: number): Buffer => {
    if (size < 0 || offset + size > frame.length) throw new TtsError('Truncated TTS frame');
    const v = frame.subarray(offset, offset + size); offset += size; return v;
  };
  const number = (): number => take(4).readUInt32BE(0);
  const blob = (): Buffer => take(number());
  const error = kind === 15 ? number() : null;
  if (kind !== 15 && [1, 3].includes(flags & 3)) take(4); // 可选 sequence
  let event = 0, sessionId = '';
  if (flags & 4) {
    event = number();
    if ([50, 51, 52].includes(event)) blob();            // connection id
    else if (!CONNECTION_EVENTS.has(event)) sessionId = blob().toString('utf8');
  }
  let payload = blob();
  if (offset !== frame.length) throw new TtsError('Unexpected data after TTS frame');
  if (compression === 1) payload = gunzipSync(payload);
  else if (compression !== 0) throw new TtsError('Unsupported TTS compression');
  if (error !== null) throw new TtsError(`TTS service error code ${error}`);
  if ([51, 151, 153].includes(event)) {
    let code: number | null = null;
    try {
      const body = JSON.parse(payload.toString('utf8'));
      if (typeof body.code === 'number') code = body.code;
      else if (typeof body.status_code === 'number') code = body.status_code;
    } catch { /* 无 JSON 体则只报事件 */ }
    throw new TtsError(`TTS service rejected the connection or session (event ${event}, code ${code})`);
  }
  return { kind, event, sessionId, payload };
}

// —— 正文分块：按 UTF-8 字节宽度切，不破坏字符（对应 py text_chunks）——
function* textChunks(text: string, maxBytes = 800): Generator<string> {
  let chunk: string[] = [], size = 0;
  for (const char of text) {
    const width = Buffer.byteLength(char, 'utf8');
    if (chunk.length && size + width > maxBytes) { yield chunk.join(''); chunk = []; size = 0; }
    chunk.push(char); size += width;
  }
  if (chunk.length) yield chunk.join('');
}

function requestBody(profile: TtsProfile, event: number, text?: string): object {
  const params: Record<string, unknown> = {
    speaker: profile.speaker,
    audio_params: {
      format: 'mp3', sample_rate: 24000,
      speech_rate: profile.speechRate ?? 0, loudness_rate: profile.loudnessRate ?? 0,
      enable_subtitle: false,
    },
  };
  if (profile.model) params.model = profile.model;
  if (text !== undefined) params.text = text;
  return { user: { uid: 'story-forge' }, namespace: 'BidirectionalTTS', event, req_params: params };
}

class Socket {
  private queue: Message[] = [];
  private waiters: ((m: Message) => void)[] = [];
  private closed: Error | null = null;
  constructor(private ws: WebSocket) {
    ws.on('message', (data: WebSocket.RawData) => {
      try {
        const m = unpack(Buffer.from(data as ArrayBuffer));
        const w = this.waiters.shift();
        if (w) w(m); else this.queue.push(m);
      } catch (e) { this.closed = e as Error; this.waiters.splice(0).forEach(w => w(undefined as never)); }
    });
    ws.on('error', (err: Error) => { this.closed = err; this.waiters.splice(0).forEach(w => w(undefined as never)); });
    ws.on('close', () => { if (!this.closed) this.closed = new TtsError('连接被服务端关闭'); this.waiters.splice(0).forEach(w => w(undefined as never)); });
  }
  send(buf: Buffer): void { this.ws.send(buf); }
  receive(timeoutMs = 120_000): Promise<Message> {
    const queued = this.queue.shift();
    if (queued) return Promise.resolve(queued);
    if (this.closed) return Promise.reject(this.closed);
    return new Promise<Message>((resolve, reject) => {
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(fn);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new TtsError('TTS 接收超时'));
      }, timeoutMs);
      const fn = (m: Message) => { clearTimeout(timer); m ? resolve(m) : reject(this.closed ?? new TtsError('连接中断')); };
      this.waiters.push(fn);
    });
  }
  async expect(event: number, session = ''): Promise<void> {
    const m = await this.receive();
    if (m.kind !== 9 || m.event !== event || (session && m.sessionId !== session))
      throw new TtsError('Unexpected TTS session state');
  }
}

export interface SynthesizeOptions {
  text: string;
  profile: TtsProfile;
  apiKey: string;
  output: string;               // 目标 mp3 路径（先写 .partial，成功后改名）
  onFirstAudio?: () => void;    // 首包音频回调（UI 可标「已接通」）
}

/** 一次连接、一次会话；失败不自动重试（避免重复计费），部分音频保留为 .partial 供排查 */
export async function synthesize(opts: SynthesizeOptions): Promise<{ bytes: number }> {
  const { text, profile, apiKey, output } = opts;
  if (!text.trim()) throw new TtsError('朗读文本为空');
  if (!apiKey) throw new TtsError('尚未配置语音 API Key（设置页填写后保存）');
  const partial = `${output}.${randomUUID().slice(0, 8)}.partial`;
  const ws = new WebSocket(TTS_URL, {
    headers: {
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': profile.resourceId,
      'X-Api-Connect-Id': randomUUID(),
    },
    handshakeTimeout: 30_000,
    maxPayload: 10 * 1024 * 1024,
  });
  const opened = new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (e: Error) => reject(new TtsError(`连接失败：${e.message}`)));
    ws.once('unexpected-response', (_req, res) =>
      reject(new TtsError(`握手被拒绝（HTTP ${res.statusCode}），请检查语音 Key 与服务开通状态`)));
  });
  try {
    await opened;
    const sock = new Socket(ws);
    const session = randomUUID();
    sock.send(pack(1, {}));
    await sock.expect(50);
    sock.send(pack(100, requestBody(profile, 100), session));
    await sock.expect(150, session);

    const sendText = (async () => {
      for (const chunk of textChunks(text)) {
        sock.send(pack(200, requestBody(profile, 200, chunk), session));
        await new Promise(r => setImmediate(r));
      }
      sock.send(pack(102, {}, session));
    })();

    let size = 0, firstSent = false;
    const stream = createWriteStream(partial, { flags: 'wx' });
    try {
      for (;;) {
        const m = await sock.receive();
        if (m.sessionId !== session && !(m.kind === 11 && !m.sessionId && m.event === 0))
          throw new TtsError('TTS response belongs to a different session');
        if (m.kind === 11 && (m.event === 0 || m.event === 352)) {
          if (!firstSent) { firstSent = true; opts.onFirstAudio?.(); }
          stream.write(m.payload); size += m.payload.length;
        } else if (m.kind === 9 && m.event === 152) {
          await sendText.catch(() => {});
          if (!size) throw new TtsError('TTS completed without audio');
          break;
        } else if (!(m.kind === 9 && [154, 350, 351, 359].includes(m.event))) {
          throw new TtsError('Unexpected TTS response event');
        }
      }
    } finally {
      stream.end();
      await new Promise<void>(r => stream.close(() => r()));
    }
    // 音频收全后再礼节性关闭；此阶段的任何异常不影响已完成的音频
    try { sock.send(pack(2, {})); await sock.expect(52); } catch { /* ignore */ }
    const renamed = await renameReplace(partial, output);
    if (!renamed) throw new TtsError('无法保存输出文件（被占用？）');
    return { bytes: size };
  } catch (e) {
    throw e instanceof TtsError ? e : new TtsError(`TTS 失败：${(e as Error).message}`);
  } finally {
    try { ws.close(); } catch { /* ignore */ }
  }
}

function renameReplace(from: string, to: string): boolean {
  const fs = require('node:fs') as typeof import('node:fs');
  try { fs.renameSync(from, to); return true; }
  catch { try { fs.copyFileSync(from, to); fs.unlinkSync(from); return true; } catch { return false; } }
}

/**
 * 音频完整性校验（纯 ffmpeg，不带 ffprobe 省一半安装包体积）：
 * 完整解码到 null 同时抓 stderr 的 Duration / Audio: 行——解码全程无错 = 文件完整，
 * Duration 可解析 = 元数据健康，Audio: mp3 = 编码格式正确。
 */
export function validateAudio(path: string): { duration: number } {
  const probe = spawnSync(ffmpegBin(), ['-v', 'info', '-xerror', '-i', path, '-f', 'null', '-'],
    { encoding: 'utf8', timeout: 600_000 });
  const info = `${probe.stderr || ''}`;
  const durationMatch = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const duration = durationMatch
    ? Number(durationMatch[1]) * 3600 + Number(durationMatch[2]) * 60 + Number(durationMatch[3])
    : 0;
  if (probe.status !== 0) throw new TtsError(`音频解码校验失败，文件可能不完整：${info.slice(-200)}`);
  if (duration <= 0) throw new TtsError('无法读取音频时长');
  if (!/Audio:\s*mp3/i.test(info)) throw new TtsError('TTS 结果不是有效的 MP3');
  return { duration };
}
