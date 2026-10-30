// 渲染桥：隐藏 worker 窗口（WebCodecs 硬件编码）负责出帧，主进程只收发数据
import { app, BrowserWindow, ipcMain } from 'electron';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import type { RenderJob, Shot, SubtitleCue } from '../../shared/types';

let worker: BrowserWindow | null = null;
let workerReady = false;
let workerReadyWaiter: (() => void) | null = null;

function markWorkerReady(): void {
  workerReady = true;
  workerReadyWaiter?.();
  workerReadyWaiter = null;
}
ipcMain.on('forge:worker-ready', () => markWorkerReady());

async function ensureWorker(): Promise<BrowserWindow> {
  if (worker && !worker.isDestroyed()) return worker;
  workerReady = false;
  worker = new BrowserWindow({
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false },
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl && !app.isPackaged) void worker.loadURL(`${devUrl}/worker.html`);
  else void worker.loadFile(join(__dirname, '../renderer/worker.html'));
  worker.on('closed', () => { worker = null; workerReady = false; });
  // 等 worker 页面完成加载并握手（修复：页面未加载完就 send 会丢消息导致永久挂起）
  await new Promise<void>(resolve => {
    if (workerReady) return resolve();
    workerReadyWaiter = resolve;
    setTimeout(() => { workerReadyWaiter = null; resolve(); }, 20_000);
  });
  return worker;
}

export interface RenderProgress { (pct: number, message: string): void }

export interface RenderRequest {
  width: number; height: number; fps: number; duration: number;
  shots: (Pick<Shot, 'id' | 'start' | 'end'> & { zoomIn: boolean; pivotY: number; image: string })[];
  cues: SubtitleCue[];
}

/** 编码纯视频轨（无音轨）；音频由 ffmpeg 在最后一步合入 */
export function renderVideo(req: RenderRequest, onProgress: RenderProgress): Promise<Buffer> {
  return new Promise<Buffer>(async (resolve, reject) => {
    const win = await ensureWorker();
    const jobId = `r-${Date.now()}`;
    const timer = setTimeout(() => cleanup(new Error('渲染超时（15 分钟）')), 15 * 60_000);
    const onResult = (_e: unknown, r: { jobId: string; mp4?: ArrayBuffer; error?: string }) => {
      if (r.jobId !== jobId) return;
      cleanup(r.error ? new Error(r.error) : null, r.mp4 ? Buffer.from(r.mp4) : undefined);
    };
    const onPct = (_e: unknown, p: { jobId: string; pct: number; message: string }) => {
      if (p.jobId === jobId) onProgress(p.pct, p.message);
    };
    function cleanup(err: Error | null, mp4?: Buffer) {
      clearTimeout(timer);
      ipcMain.removeListener('forge:render-result', onResult);
      ipcMain.removeListener('forge:render-progress', onPct);
      err ? reject(err) : resolve(mp4!);
    }
    ipcMain.on('forge:render-result', onResult);
    ipcMain.on('forge:render-progress', onPct);
    try {
      const images = [];
      for (const s of req.shots) {
        const buf = await readFile(s.image);
        images.push({
          id: s.id,
          png: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer,
        });
      }
      const job: RenderJob = {
        jobId, width: req.width, height: req.height, fps: req.fps, duration: req.duration,
        shots: req.shots.map(({ image: _image, ...rest }) => rest),
        cues: req.cues, images,
      };
      win.webContents.send('forge:render-job', job);
    } catch (e) { cleanup(e as Error); }
  });
}
