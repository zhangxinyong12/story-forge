// 渲染 worker：WebCodecs 硬件编码 + Canvas 逐帧绘制
// 运镜规范：幅度 amp = min(0.0065 × 镜长秒, 0.16)，缓入缓出铺满整镜，邻镜推拉交替
interface JobShot { id: string; start: number; end: number; zoomIn: boolean; pivotY: number }
interface JobCue { start: number; end: number; text: string }
interface RenderJob {
  jobId: string; width: number; height: number; fps: number; duration: number;
  shots: JobShot[]; cues: JobCue[]; images: { id: string; png: ArrayBuffer }[];
}
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

declare global {
  interface Window {
    forgeWorker: {
      ready(): void;
      onJob(cb: (job: RenderJob) => void): void;
      progress(jobId: string, pct: number, message: string): void;
      result(jobId: string, error: string | null, mp4?: ArrayBuffer): void;
    };
  }
}

import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

const easeInOutCubic = (t: number): number =>
  t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

function wrapText(ctx: Ctx2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const ch of text) {
    if (ctx.measureText(line + ch).width > maxWidth && line) { lines.push(line); line = ch; }
    else line += ch;
  }
  if (line) lines.push(line);
  return lines.slice(-2); // 最多两行
}

function drawSubtitle(
  ctx: Ctx2D, cue: JobCue | null, w: number, h: number,
): void {
  if (!cue) return;
  const fontSize = Math.round(h * 0.030);           // ≈58px @1920
  ctx.font = `600 ${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  const lines = wrapText(ctx, cue.text, w * 0.86);
  const lineHeight = Math.round(fontSize * 1.35);
  const baseY = h * 0.86 - (lines.length - 1) * lineHeight;
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.strokeStyle = 'rgba(0,0,0,0.9)';
  ctx.lineWidth = fontSize * 0.16;
  ctx.fillStyle = '#ffffff';
  lines.forEach((line, i) => {
    const y = baseY + i * lineHeight;
    ctx.strokeText(line, w / 2, y);
    ctx.fillText(line, w / 2, y);
  });
}

function sleep(ms: number): Promise<void> { return new Promise(r => setTimeout(r, ms)); }

async function runJob(job: RenderJob): Promise<ArrayBuffer> {
  const { jobId, width, height, fps, duration, shots, cues } = job;
  const bitmaps = new Map<string, ImageBitmap>();
  for (const im of job.images) {
    bitmaps.set(im.id, await createImageBitmap(new Blob([im.png], { type: 'image/png' })));
  }

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  const muxer = new Muxer({
    target: new ArrayBufferTarget(),
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory',
  });
  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: e => { encoderError = e as Error; },
  });
  encoder.configure({
    codec: 'avc1.640028', width, height,
    bitrate: 8_000_000, framerate: fps, latencyMode: 'quality',
  });

  const totalFrames = Math.max(...shots.map(s => Math.round(s.end * fps)));
  const gopSize = fps * 2;
  let done = 0;

  for (const shot of shots) {
    const bmp = bitmaps.get(shot.id);
    if (!bmp) throw new Error(`缺少图片：${shot.id}`);
    const f0 = Math.round(shot.start * fps);
    const f1 = Math.round(shot.end * fps);
    const span = Math.max(1, f1 - f0);
    const len = shot.end - shot.start;
    const amp = Math.min(0.0065 * len, 0.16);
    const z0 = shot.zoomIn ? 1 : 1 + amp;
    const z1 = shot.zoomIn ? 1 + amp : 1;
    const baseScale = Math.max(width / bmp.width, height / bmp.height);
    const px = 0.5, py = shot.pivotY ?? 0.5;

    for (let f = f0; f < f1; f++) {
      if (encoderError) throw encoderError;
      const t = (f - f0) / span;
      const scale = z0 + (z1 - z0) * easeInOutCubic(t);
      const dw = bmp.width * baseScale * scale;
      const dh = bmp.height * baseScale * scale;
      const dx = -(dw - width) * px;
      const dy = -(dh - height) * py;

      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bmp, dx, dy, dw, dh);

      const sec = f / fps;
      const cue = cues.find(c => sec >= c.start && sec < c.end) ?? null;
      drawSubtitle(ctx, cue, width, height);

      const frame = new VideoFrame(canvas, {
        timestamp: Math.round(f * 1e6 / fps),
        duration: Math.round(1e6 / fps),
      });
      encoder.encode(frame, { keyFrame: f % gopSize === 0 });
      frame.close();
      while (encoder.encodeQueueSize > 8) await sleep(4);

      done++;
      if (done % 20 === 0 || done === totalFrames) {
        const pct = Math.round(done / totalFrames * 98);
        window.forgeWorker.progress(jobId, pct, `渲染中 ${done}/${totalFrames} 帧`);
      }
    }
  }

  await encoder.flush();
  muxer.finalize();
  return (muxer.target as ArrayBufferTarget).buffer;
}

window.forgeWorker.ready();
window.forgeWorker.onJob(job => {
  void (async () => {
    try {
      const mp4 = await runJob(job);
      window.forgeWorker.progress(job.jobId, 100, '编码完成');
      window.forgeWorker.result(job.jobId, null, mp4);
    } catch (e) {
      window.forgeWorker.result(job.jobId, (e as Error).message);
    }
  })();
});

export {};
