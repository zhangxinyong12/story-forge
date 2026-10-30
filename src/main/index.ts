// Electron 主进程入口：窗口、IPC、API Key 连通性测试
import { app, BrowserWindow, clipboard, ipcMain, shell, safeStorage, nativeImage } from 'electron';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { GenerateConfig, Settings } from '../shared/types';
import { loadSettings, saveSettings } from './store';
import { IMAGE_MODELS, TEMPLATES, VOICES } from './templates';
import { runProject, cancelRun } from './pipeline/run';
import { chat } from './pipeline/llm';
import { synthesize, validateAudio } from './pipeline/tts';
import { expireSession, getAuthState, heartbeat, login, logout, restoreSession, setSessionStore } from './auth/backendClient';
import { initDeviceFingerprint } from './auth/deviceFingerprint';

let win: BrowserWindow | null = null;

// —— 线上授权（卡密激活）——
// 开发模式绕过：仅未打包 + 显式环境变量时生效；打包版 isPackaged=true 恒为 false，
// 环境变量无法打开口子。用于授权后台尚未注册 REELBOOK 产品时的本地开发。
const AUTH_BYPASS = !app.isPackaged && process.env.REELBOOK_AUTH_BYPASS === '1';

// 卡密本地持久化：userData/auth-session.json（登录记住卡密，退出登录即删除）。
const sessionFile = join(app.getPath('userData'), 'auth-session.json');
setSessionStore({
  loadSession: () => {
    try {
      const encrypted = readFileSync(sessionFile);
      const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(encrypted) : encrypted.toString('utf8');
      const data = JSON.parse(text) as { cdk?: unknown; expiresAt?: unknown; deviceCode?: unknown; sessionSig?: unknown; issuedAt?: unknown };
      if (typeof data.cdk !== 'string' || !data.cdk.trim()) return null;
      const expiresAt = typeof data.expiresAt === 'number' && Number.isFinite(data.expiresAt) ? data.expiresAt : null;
      const deviceCode = typeof data.deviceCode === 'string' && data.deviceCode.trim() ? data.deviceCode.trim() : undefined;
      const sessionSig = typeof data.sessionSig === 'string' && data.sessionSig.trim() ? data.sessionSig.trim() : undefined;
      const issuedAt = typeof data.issuedAt === 'number' && Number.isFinite(data.issuedAt) ? data.issuedAt : undefined;
      return { cdk: data.cdk.trim(), expiresAt, deviceCode, sessionSig, issuedAt };
    } catch {
      return null;
    }
  },
  saveSession: (session) => {
    const text = `${JSON.stringify({ v: 2, savedAt: new Date().toISOString(), ...session }, null, 2)}\n`;
    const value = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8');
    writeFileSync(sessionFile, value);
  },
  clearSession: () => {
    try { rmSync(sessionFile, { force: true }); } catch { /* 文件不存在即视为已清除 */ }
  },
});

/** 花钱/耗时接口的主进程侧鉴权门（渲染层登录门之外的第二道保险）。 */
function assertAuthed(): void {
  if (AUTH_BYPASS) return;
  if (!getAuthState().authenticated) throw new Error('尚未授权，请先登录');
}

function createWindow(): void {
  // 图标基址用 app 根目录：dev 下是项目根（assets 在那里），打包后是 app.asar 根（electron-builder files 已含 assets/icon/**）
  const iconBase = join(app.getAppPath(), 'assets', 'icon');
  let icon: Electron.NativeImage | undefined;
  try {
    // nativeImage 不支持 ico，用 PNG；缓冲区方式避开非 ASCII 路径静默失败
    icon = nativeImage.createFromBuffer(readFileSync(join(iconBase, 'icon_256.png')));
  } catch { /* 图标缺失不阻塞开窗（不应发生：dev 项目根与打包 files 均含 assets/icon） */ }
  win = new BrowserWindow({
    width: 1240, height: 840, minWidth: 980, minHeight: 640,
    backgroundColor: '#faf6f0',
    autoHideMenuBar: true,
    ...(icon && !icon.isEmpty() ? { icon } : {}),
    show: !process.argv.includes('--smoke-pipeline'),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false },
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl && !app.isPackaged) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
}

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

function registerIpc(): void {
  ipcMain.handle('forge:get-settings', () => loadSettings());
  ipcMain.handle('forge:save-settings', (_e, s: Settings) => saveSettings(s));
  ipcMain.handle('forge:list-templates', () => TEMPLATES);
  ipcMain.handle('forge:list-voices', () => VOICES);
  ipcMain.handle('forge:list-image-models', () => IMAGE_MODELS);
  ipcMain.handle('forge:env', () => ({ encryption: safeStorage.isEncryptionAvailable() }));

  ipcMain.handle('forge:test-ark', async () => {
    try {
      assertAuthed();
      const s = loadSettings();
      const reply = await chat(s, '回复两个字母：OK', { maxTokens: 512, timeoutMs: 60_000 });
      return { ok: true, message: `连通成功（模型回复：${reply.slice(0, 20)}）` };
    } catch (e) { return { ok: false, message: (e as Error).message }; }
  });

  // 真实连通性测试：合成 2 字语音（费用可忽略）。音色可用性因账号而异，测试用大众音色。
  ipcMain.handle('forge:test-speech', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-test-'));
    const out = join(dir, 't.mp3');
    try {
      assertAuthed();
      const s = loadSettings();
      if (!s.speechApiKey) return { ok: false, message: '尚未填写语音 API Key' };
      await synthesize({
        text: '你好。', apiKey: s.speechApiKey,
        profile: { speaker: 'zh_female_cancan_uranus_bigtts', resourceId: 'seed-tts-2.0' },
        output: out,
      });
      validateAudio(out);
      return { ok: true, message: '连通成功（已合成测试语音）' };
    } catch (e) {
      return { ok: false, message: `${(e as Error).message}` };
    } finally {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });

  ipcMain.handle('forge:suggest-topics', async (_e, templateId: string, keyword: string) => {
    assertAuthed();
    const { suggestTopics } = await import('./pipeline/topics');
    return suggestTopics(loadSettings(), templateId, keyword ?? '');
  });

  // —— 发布文案包（按平台按需生成）——
  ipcMain.handle('forge:list-platforms', () => {
    const { PLATFORMS } = require('./pipeline/publish') as typeof import('./pipeline/publish');
    return PLATFORMS as import('../shared/types').PlatformDef[];
  });
  /** 项目目录安全校验：必须是 projects 根下的直接子目录（与 delete-project 同一约束） */
  function assertProjectDir(dir: string): string {
    const path = require('node:path') as typeof import('node:path');
    const resolved = path.resolve(String(dir ?? ''));
    const root = path.resolve(path.join(app.getPath('userData'), 'projects'));
    if (!resolved.startsWith(root + path.sep) || path.dirname(resolved) !== root) {
      throw new Error('项目路径不在作品库内，已拒绝操作');
    }
    return resolved;
  }
  ipcMain.handle('forge:get-publish', (_e, dir: string) => {
    const { readPublish } = require('./pipeline/publish') as typeof import('./pipeline/publish');
    return readPublish(assertProjectDir(dir));
  });
  ipcMain.handle('forge:generate-publish', async (_e, dir: string, platformId: string) => {
    assertAuthed();
    const { generatePublishKit } = await import('./pipeline/publish');
    return generatePublishKit(loadSettings(), assertProjectDir(dir), String(platformId ?? ''));
  });
  ipcMain.handle('forge:save-publish', (_e, dir: string, kit: import('../shared/types').PublishKit) => {
    const { savePublishKit } = require('./pipeline/publish') as typeof import('./pipeline/publish');
    savePublishKit(assertProjectDir(dir), kit);
    return { ok: true };
  });
  ipcMain.on('forge:copy-text', (_e, text: string) => clipboard.writeText(String(text ?? '')));

  ipcMain.handle('forge:list-projects', () => {
    const { listProjects } = require('./library') as typeof import('./library');
    return listProjects();
  });
  ipcMain.handle('forge:delete-project', async (_e, dir: string) => {
    try {
      const path = require('node:path') as typeof import('node:path');
      const root = path.join(app.getPath('userData'), 'projects');
      const resolved = path.resolve(dir);
      const rootResolved = path.resolve(root);
      if (!resolved.startsWith(rootResolved + path.sep) || path.dirname(resolved) !== rootResolved) {
        return { ok: false, message: '路径不在作品库内，已拒绝删除' };
      }
      const { rmSync } = require('node:fs') as typeof import('node:fs');
      rmSync(resolved, { recursive: true, force: true });
      return { ok: true, message: '已删除' };
    } catch (e) {
      return { ok: false, message: (e as Error).message };
    }
  });
  ipcMain.handle('forge:run', async (_e, cfg: GenerateConfig) => {
    try {
      assertAuthed();
      return await runProject(cfg, e => send('forge:progress', e));
    } catch (e) {
      const err = e as Error;
      send('forge:progress', { stage: 'done', status: 'error', message: err.message });
      throw err;
    }
  });
  ipcMain.on('forge:cancel', () => cancelRun());
  ipcMain.on('forge:reveal', (_e, p: string) => shell.showItemInFolder(p));
  ipcMain.on('forge:open-external', (_e, url: string) => void shell.openExternal(url));

  // —— 授权 IPC（开发绕过模式下所有返回 authenticated=true 的常驻态，渲染层门恒开）——
  const bypassState = (message: string) => ({
    authenticated: true, cdkMasked: '', expiresAt: null,
    deviceCode: '', message, bypass: true,
  });
  // 首次查询授权状态时先从磁盘恢复会话并向后台校验；渲染层启动屏等待这一步。
  // 首次调用必须返回 restoreSession() 的结果：它会带上失效原因（「卡密已过期」「设备不匹配」等）供登录页横幅展示。
  let sessionRestored = false;
  ipcMain.handle('auth:status', async () => {
    if (AUTH_BYPASS) return bypassState('开发模式：已绕过授权（REELBOOK_AUTH_BYPASS=1）');
    if (!sessionRestored) {
      sessionRestored = true;
      return restoreSession();
    }
    return getAuthState();
  });
  ipcMain.handle('auth:login', (_e, cdk: string) => AUTH_BYPASS ? bypassState('开发模式：已绕过授权') : login(String(cdk ?? '')));
  ipcMain.handle('auth:heartbeat', () => AUTH_BYPASS ? bypassState('开发模式：已绕过授权') : heartbeat());
  ipcMain.handle('auth:logout', () => AUTH_BYPASS ? bypassState('开发模式：已绕过授权') : logout());
  // 本地到期到点踢出：渲染层秒级倒计时到点后调用，清除会话切回登录页。
  ipcMain.handle('auth:expire', () => AUTH_BYPASS ? bypassState('开发模式：已绕过授权') : expireSession());
}

// 供渲染 worker 窗口回传结果/进度
export function workerIpc(): void {
  // 仅注册转发占位；具体收发在 pipeline/render.ts 中按需挂载
}

// —— 端到端冒烟：electron . --smoke-pipeline --topic "<主题>" [--template book|history|character] ——
// 使用环境变量 ARK_API_KEY / VOLC_TTS_API_KEY（或已保存设置），真实调用付费 API，验证全链路
if (process.argv.includes('--smoke-pipeline')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const topic = argOf('--topic') ?? '中国第一个状元孙伏伽';
  const templateId = (argOf('--template') ?? 'book') as 'book' | 'history' | 'character';
  void app.whenReady().then(async () => {
    try {
      const { saveSettings, loadSettings } = await import('./store');
      const base = loadSettings();
      await saveSettings({
        ...base,
        arkApiKey: base.arkApiKey || process.env.ARK_API_KEY || '',
        speechApiKey: base.speechApiKey || process.env.DOUBAO_TTS_API_KEY || process.env.VOLC_TTS_API_KEY || '',
      });
      const { runProject } = await import('./pipeline/run');
      const result = await runProject({ templateId, topic, voiceId: 'zh_female_cancan_uranus_bigtts',
        imageModelId: 'doubao-seedream-5-0-flash-260915' }, e => {
        if (e.status !== 'progress' || e.pct !== undefined) console.log(`[${e.stage}] ${e.message}`);
      });
      console.log('PIPELINE OK ->', result.finalPath);
      app.exit(0);
    } catch (e) {
      console.error('PIPELINE FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 故事写稿冒烟：electron . --smoke-story --template history --topic "<主题>" ——
// 只调文本模型（费用几分钱），验证 DNA 提示词与稿件质量
if (process.argv.includes('--smoke-story')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const tpl = argOf('--template') ?? 'history';
  const topic = argOf('--topic') ?? '张居正考成法改革';
  const model = argOf('--model');
  void app.whenReady().then(async () => {
    try {
      const { saveSettings, loadSettings } = await import('./store');
      const base = loadSettings();
      await saveSettings({
        ...base,
        llmModel: model ?? base.llmModel,
        arkApiKey: base.arkApiKey || process.env.ARK_API_KEY || '',
        speechApiKey: base.speechApiKey || process.env.VOLC_TTS_API_KEY || '',
      });
      const { writeScript } = await import('./pipeline/write');
      const { suggestTopics } = await import('./pipeline/topics');
      const { TEMPLATES } = await import('./templates');
      const template = TEMPLATES.find(t => t.id === tpl) ?? TEMPLATES[0];
      const topics = await suggestTopics(loadSettings(), template.id, topic);
      console.log('TOPICS:', JSON.stringify(topics, null, 1).slice(0, 800));
      const script = await writeScript(loadSettings(), template, topic);
      console.log('SCRIPT_CHARS:', [...script].length);
      console.log('SCRIPT_HEAD:\n' + script.slice(0, 400));
      console.log('STORY SMOKE OK');
      app.exit(0);
    } catch (e) {
      console.error('STORY SMOKE FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

app.whenReady().then(async () => {
  // 设备指纹必须在任何授权请求（auth:status 恢复会话/登录/心跳）之前就绪；
  // 冷启动首次多花约 0.5~2 秒（PowerShell 读主板 UUID），之后走缓存每次启动只读一次注册表。
  await initDeviceFingerprint(app.getPath('userData'));
  // 改名迁移：历代旧 userData → 当前目录（数据不丢）
  // settings 与 projects 各自独立判断，避免一项已迁导致另一项被跳过
  try {
    const { existsSync, mkdirSync, readdirSync, copyFileSync } = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const current = app.getPath('userData');
    const legacyDirs = ['智映工坊 VidForge', '故事成片 StoryForge']
      .map(n => path.join(app.getPath('appData'), n));
    for (const legacy of legacyDirs) {
      if (!existsSync(legacy) || legacy === current) continue;
      if (existsSync(path.join(legacy, 'settings.json'))
          && !existsSync(path.join(current, 'settings.json'))) {
        mkdirSync(current, { recursive: true });
        copyFileSync(path.join(legacy, 'settings.json'), path.join(current, 'settings.json'));
      }
      const legacyProjects = path.join(legacy, 'projects');
      const dest = path.join(current, 'projects');
      const destEmpty = !existsSync(dest) || readdirSync(dest).length === 0;
      if (existsSync(legacyProjects) && destEmpty) {
        mkdirSync(dest, { recursive: true });
        for (const name of readdirSync(legacyProjects)) {
          const src = path.join(legacyProjects, name);
          mkdirSync(path.join(dest, name), { recursive: true });
          for (const f of readdirSync(src)) copyFileSync(path.join(src, f), path.join(dest, name, f));
        }
      }
    }
  } catch { /* 迁移失败不阻塞启动 */ }
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { app.quit(); });

// —— 冒烟测试入口：electron . --smoke-render --img <png> [--out <mp4>] ——
if (process.argv.includes('--smoke-render')) {
  const img = process.argv[process.argv.indexOf('--img') + 1];
  const outIdx = process.argv.indexOf('--out');
  const out = outIdx > 0 ? process.argv[outIdx + 1] : 'smoke_out.mp4';
  void app.whenReady().then(async () => {
    try {
      const { renderVideo } = await import('./pipeline/render');
      const { writeFileSync } = await import('node:fs');
      const cues = [{ start: 0, end: 2, text: '冒烟测试字幕' }, { start: 2, end: 4, text: '第二行字幕，检查运镜与烧录。' }];
      const buf = await renderVideo({
        width: 1080, height: 1920, fps: 30, duration: 4,
        shots: [
          { id: 'S001', start: 0, end: 2, zoomIn: true, pivotY: 0.5, image: img },
          { id: 'S002', start: 2, end: 4, zoomIn: false, pivotY: 0.5, image: img },
        ],
        cues,
      }, () => {});
      writeFileSync(out, buf);
      console.log(`SMOKE OK ${buf.length} bytes -> ${out}`);
      app.exit(0);
    } catch (e) {
      console.error('SMOKE FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}
