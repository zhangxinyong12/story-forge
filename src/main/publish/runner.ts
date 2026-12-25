// 自动发布执行器：隐藏窗口步骤机（登录校验 → 发视频 → 上传 → 文案 → 标注 → 定时 → 发表）
// 每步日志经 PubEvent 推送；失败截图存 userData/publish-logs/<taskId>/，排障可回放。
import { BrowserWindow, app } from 'electron';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { PubEvent, PubTask } from '../../shared/types';
import {
  CHAN_HOME, LOGIN_PROBE, accountOf, applyUa, looksLoggedIn, sleep, webPrefs,
} from './accounts';
import {
  jsFillDescription, jsFillTitle, jsFinalProbe, jsOpenPublish, jsProbeForm,
  jsPublish, jsSetAiLabel, jsSetSchedule, jsUploadCover, jsUploadProgress, jsUploadVideo,
} from './pageScripts';

export interface RunResult { ok: boolean; note?: string; error?: string; unbound?: boolean }

type Emit = (e: PubEvent) => void;

const HUMAN = (): Promise<void> => sleep(600 + Math.random() * 900);

function parse<T>(raw: string): T {
  try { return JSON.parse(raw) as T; } catch { return {} as T; }
}

/** 描述纯文本 → contenteditable HTML（转义 + 换行转 <br>，# 话题保持原样） */
function descToHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');
}

/** 临时单文件服务（127.0.0.1 随机端口；CORS + PNA 头，页面内 fetch 可直取） */
function serveFile(filePath: string, contentType: string, downloadName: string): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    // 全量读入再响应（勿改 createReadStream pipe：stream 方式传大文件会被页面 fetch 中断，2026-12-02 实测）
    let data: Buffer;
    try {
      data = readFileSync(filePath);
    } catch (e) {
      reject(e); return;
    }
    const server = createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      // COEP require-corp 页面下跨源响应 body 读取需 CORP 头（缺它 GET 大文件 net::ERR_FAILED，HEAD 不触发）
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': data.length });
      res.end(data);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ url: `http://127.0.0.1:${port}/${downloadName}`, close: () => server.close() });
    });
  });
}

/** 轮询页面脚本直到条件满足或超时；onTick 用于进度上报 */
async function waitFor<T>(
  win: BrowserWindow, js: () => string, check: (v: T) => boolean,
  timeoutMs: number, intervalMs = 1500, onTick?: (v: T) => void,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last = {} as T;
  while (Date.now() < deadline) {
    if (win.isDestroyed()) throw new Error('执行窗口被关闭');
    try {
      last = parse<T>(await win.webContents.executeJavaScript(js(), true));
      onTick?.(last);
      if (check(last)) return last;
    } catch { /* 页面跳转中执行失败属正常 */ }
    await sleep(intervalMs);
  }
  throw new Error('等待超时');
}

export async function runTask(task: PubTask, emit: Emit): Promise<RunResult> {
  const acc = accountOf(task.accountId);
  if (!acc) return { ok: false, error: '账号不存在（可能已被删除）' };
  applyUa(acc.partition);
  const logDir = join(app.getPath('userData'), 'publish-logs', task.id);
  mkdirSync(logDir, { recursive: true });

  const log = (m: string): void => emit({ taskId: task.id, accountId: acc.id, status: 'publishing', message: m });
  const win = new BrowserWindow({
    // 宽窗必要：新版视频管理页在窄窗（≤1280）下会折叠「发表视频」按钮
    show: false, width: 1920, height: 1080,
    webPreferences: webPrefs(acc.partition),
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // 总看门狗：任何一步卡死（含页面假死）最终由销毁窗口兜底解除
  const watchdog = setTimeout(() => {
    try { if (!win.isDestroyed()) win.destroy(); } catch { /* ignore */ }
  }, 25 * 60_000);

  const shot = async (name: string): Promise<void> => {
    try {
      if (!win.isDestroyed()) {
        const img = await win.webContents.capturePage();
        if (!img.isEmpty()) writeFileSync(join(logDir, name), img.toPNG());
      }
    } catch { /* 截图失败不影响主流程 */ }
  };
  let stepNo = 0;
  const step = async (m: string): Promise<void> => {
    stepNo++;
    log(`${stepNo}. ${m}`);
    await HUMAN();
  };
  // 排障：转发页面 console（fetch 失败等网络错误 Chromium 会打 console 警告）
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 2 || /fetch|net|ERR|blocked|refused/i.test(message)) log(`[console] ${message.slice(0, 160)} (${source.slice(0, 40)}:${line})`);
  });

  try {
    await step('打开视频号助手，校验登录态');
    await win.loadURL(CHAN_HOME);
    let loggedIn = false;
    try {
      await waitFor<{ url: string; host: string; hits: string[] }>(
        win, () => LOGIN_PROBE, p => looksLoggedIn(p), 20_000, 1200);
      loggedIn = true;
    } catch { /* 未检出登录特征 */ }
    if (!loggedIn) {
      await shot('fail-登录态.png');
      return { ok: false, error: '该账号登录态已失效，请到「自动发布」页重新绑定（重新扫码一次即可）', unbound: true };
    }

    await step('打开发表页');
    // 新版控制台「发表视频」按钮依赖窗口宽度且点击模拟不稳定：直达 /post/create 路由最稳
    // （登录态分区下 loadURL 直达即渲染完整发表表单，2026-12-02 真机验证）
    await win.loadURL('https://channels.weixin.qq.com/platform/post/create');
    try {
      await waitFor<{ fileInputs: number }>(win, () => jsProbeForm, v => v.fileInputs > 0, 30_000);
    } catch {
      await shot('fail-入口.png');
      return { ok: false, error: '发表页未出现上传控件（当前页加载失败或页面改版，请把 publish-logs 截图反馈）' };
    }

    await step('上传视频（base64 分块注入，零网络传输）');
    // 历史坑：页面内 fetch 本地 http 服务的大文件一律 net::ERR_FAILED（HEAD 正常 GET 断；8899/serveFile/CDP 兜底均失败，
    // 根因在网络栈策略层无法从服务端修）。改为：主进程读文件转 base64 → 分块写入 window 变量 → 页面内 data: URL 构造 Blob → DataTransfer 注入。
    try {
      const b64 = readFileSync(task.videoPath).toString('base64');
      await win.webContents.executeJavaScript('window.__rb64 = ""', true);
      const CHUNK = 8 * 1024 * 1024;
      for (let i = 0; i < b64.length; i += CHUNK) {
        await win.webContents.executeJavaScript(`window.__rb64 += ${JSON.stringify(b64.slice(i, i + CHUNK))}`, true);
      }
      const up = parse<{ ok: boolean; size?: number; error?: string }>(await win.webContents.executeJavaScript(`(async () => {
        try {
          // atob + Uint8Array 直接构造（data: URL fetch 对大体积会 Failed to fetch）
          const bin = atob(window.__rb64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = new Blob([bytes], { type: 'video/mp4' });
          window.__rb64 = '';
          const inputs = __deepAll('input[type=file]');
          if (!inputs.length) return JSON.stringify({ ok: false, error: '未找到上传控件' });
          const input = inputs.find(i => (i.accept || '').includes('video')) || inputs[0];
          const file = new File([blob], 'video.mp4', { type: 'video/mp4' });
          const dt = new DataTransfer();
          dt.items.add(file);
          input.files = dt.files;
          input.dispatchEvent(new Event('change', { bubbles: true }));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return JSON.stringify({ ok: true, size: blob.size });
        } catch (e) { return JSON.stringify({ ok: false, error: String(e).slice(0, 80) }); }
      })()`, true));
      if (!up.ok) throw new Error(up.error ?? '注入未知失败');
      log(`视频已注入（${Math.round((up as { size?: number }).size! / 1048576)}MB）`);
    } catch (e) {
      await shot('fail-注入上传.png');
      return { ok: false, error: `上传注入失败：${(e as Error).message.slice(0, 90)}` };
    }

    await step('等待上传与转码完成');
    let lastMsg = '';
    try {
      // 完成判定：描述框在 + 无百分比进度 + 无「取消上传」按钮（新版进度条为图形不显示文字百分比）
      await waitFor<{ pct: number | null; raw: string; uploading?: boolean; editors: number }>(
        win, () => jsUploadProgress, v => v.editors > 0 && v.pct === null && !v.uploading,
        20 * 60_000, 4000,
        v => {
          const m = v.raw || (v.pct !== null ? `上传 ${v.pct}%` : (v.uploading ? '上传进行中' : ''));
          if (m && m !== lastMsg) { lastMsg = m; log(m); }
        });
    } catch {
      await shot('fail-上传超时.png');
      return { ok: false, error: '上传/转码等待超时（15 分钟），请检查网络后重试' };
    }

    await step('填写标题和描述');
    const desc = parse<{ ok: boolean; error?: string }>(
      await win.webContents.executeJavaScript(jsFillDescription(descToHtml(task.description)), true));
    if (!desc.ok) {
      await shot('fail-描述.png');
      return { ok: false, error: `填描述失败：${desc.error ?? ''}` };
    }

    await step('填写短标题');
    const ttl = parse<{ ok: boolean; error?: string }>(
      await win.webContents.executeJavaScript(jsFillTitle(task.title), true));
    if (!ttl.ok) log('短标题输入框未找到，已跳过（不影响发布）');

    // 自定义封面（可选）：失败/改版一律降级跳过，不阻塞发布（发布页保留默认截帧）
    if (task.coverPath) {
      await step('设置自定义封面');
      try {
        const isPng = task.coverPath.toLowerCase().endsWith('.png');
        const coverSrv = await serveFile(task.coverPath, isPng ? 'image/png' : 'image/jpeg', isPng ? 'cover.png' : 'cover.jpg');
        try {
          const cv = parse<{ ok: boolean; confirmed?: boolean; error?: string }>(
            await win.webContents.executeJavaScript(jsUploadCover(coverSrv.url), true));
          if (!cv.ok) {
            await shot('fail-封面.png');
            log(`封面上传未成功（${cv.error ?? ''}），已跳过，发布后可手动更换`);
          } else {
            log(cv.confirmed ? '封面已设置' : '封面已注入（未检出确认弹窗，按生效处理）');
          }
        } finally {
          coverSrv.close();
        }
      } catch (e) {
        log(`封面步骤异常（${(e as Error).message}），已跳过`);
      }
    }

    await step('设置 AI 内容标注');
    const ai = parse<{ ok: boolean; error?: string }>(
      await win.webContents.executeJavaScript(jsSetAiLabel, true));
    if (!ai.ok) log(`AI 标注未设置（${ai.error ?? ''}），继续发布，可发布后手动补充`);

    if (!task.immediate && Date.parse(task.scheduleAt) - Date.now() > 60_000) {
      await step('设置定时发表时间');
      const at = new Date(task.scheduleAt);
      const sched = parse<{ ok: boolean; error?: string }>(await win.webContents.executeJavaScript(
        jsSetSchedule(at.getFullYear(), at.getMonth() + 1, at.getDate(), at.getHours(), at.getMinutes()), true));
      if (!sched.ok) {
        // 目标时刻可能已被前面步骤耗到过去：不失败，降级为到点直接发
        log(`微信定时设置失败（${sched.error ?? ''}），改为立即发表`);
      }
    } else if (!task.immediate) {
      log('已到预定时刻，直接发表（不走微信定时）');
    }

    await step('等待「发表」按钮就绪');
    try {
      await waitFor<{ publishFound: boolean; publishDisabled: boolean | null }>(
        win, () => jsProbeForm, v => v.publishFound && v.publishDisabled === false, 5 * 60_000, 2500);
    } catch {
      await shot('fail-发表按钮.png');
      return { ok: false, error: '「发表」按钮长时间不可用（素材可能仍在处理）' };
    }

    await step('点击发表');
    const clicked = parse<{ ok: boolean; note?: string; error?: string }>(
      await win.webContents.executeJavaScript(jsPublish, true));
    let final: { ok: boolean; note?: string } = { ok: clicked.ok, note: clicked.note };
    if (!final.ok) {
      // 页面跳转/弹窗异步：轮询成功特征再等 60 秒
      try {
        final = await waitFor<{ ok: boolean; note?: string }>(
          win, () => jsFinalProbe, v => v.ok, 60_000, 2000);
      } catch { /* 未见成功特征 */ }
    }
    if (!final.ok) {
      await shot('fail-发表.png');
      return { ok: false, error: clicked.error || '点击发表后未检测到成功特征（已截图到 publish-logs）' };
    }
    await shot('success.png');
    return { ok: true, note: final.note || '发布成功' };
  } catch (e) {
    await shot(`fail-step${stepNo}.png`);
    return { ok: false, error: (e as Error).message || String(e) };
  } finally {
    clearTimeout(watchdog);
    if (!win.isDestroyed()) win.destroy();
  }
}

/** 任务日志目录（渲染层「打开日志」用） */
export function taskLogsDir(taskId: string): string {
  return join(app.getPath('userData'), 'publish-logs', String(taskId));
}
