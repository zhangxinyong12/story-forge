// Electron 主进程入口：窗口、IPC、API Key 连通性测试
import { app, BrowserWindow, clipboard, ipcMain, shell, safeStorage, nativeImage, Tray, Menu } from 'electron';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ChatSession, GenerateConfig, PubEvent, PubSeriesInput, PubTaskInput, Settings } from '../shared/types';
import { loadSettings, saveSettings } from './store';
import { IMAGE_MODELS, TEMPLATES, VOICES } from './templates';
import { runProject, cancelRun } from './pipeline/run';
import { chat, chatStream } from './pipeline/llm';
import { buildChatContext } from './chat/prompt';
import {
  deleteSession as deleteChatSession,
  listSessions as listChatSessions,
  loadSession as loadChatSession,
  newSession as newChatSession,
  saveSession as saveChatSession,
  sessionTitle as chatTitle,
} from './chat/store';
import {
  accountOf as pubAccountOf,
  addAccount as pubAddAccount,
  checkAccount as pubCheckAccount,
  listAccounts as pubListAccounts,
  removeAccount as pubRemoveAccount,
  renameAccount as pubRenameAccount,
} from './publish/accounts';
import {
  cancelTask as pubCancelTask,
  createTask as pubCreateTask,
  listTasks as pubListTasks,
  removeTasksOfAccount as pubRemoveTasksOfAccount,
  retryTask as pubRetryTask,
  setStatus as pubSetStatus,
  taskOf as pubTaskOf,
  updateTask as pubUpdateTask,
} from './publish/plans';
import { executeNow as pubExecuteNow, startScheduler } from './publish/scheduler';
import { createSeries } from './publish/series';
import { taskLogsDir } from './publish/runner';
import { synthesize, validateAudio } from './pipeline/tts';
import { expireSession, getAuthState, heartbeat, login, logout, restoreSession, setSessionStore } from './auth/backendClient';
import { initDeviceFingerprint } from './auth/deviceFingerprint';

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;

// —— 单实例锁：二次启动唤起已有窗口（自动发布调度器全应用唯一，多开=任务重复执行风险）——
const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) { win.show(); win.focus(); }
  });
}

// —— 托盘常驻：关窗 = 最小化到托盘，调度器继续在后台跑（自动发布依赖应用常驻）——
function createTray(): void {
  try {
    const iconBase = join(app.getAppPath(), 'assets', 'icon');
    const icon = nativeImage.createFromBuffer(readFileSync(join(iconBase, 'icon_256.png')));
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
    tray.setToolTip('映卷 ReelBook · 自动发布运行中');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开映卷', click: () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } else createWindow(); } },
      { type: 'separator' },
      { label: '退出（停止自动发布）', click: () => { quitting = true; app.exit(0); } },
    ]));
    tray.on('double-click', () => { if (win && !win.isDestroyed()) { win.show(); win.focus(); } });
  } catch { /* 托盘创建失败不阻塞（少见：仅影响后台化体验） */ }
}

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
    show: !(process.argv.includes('--smoke-pipeline') || process.argv.includes('--smoke-chat')
      || process.argv.includes('--smoke-boot')
      || process.argv.includes('--hidden')
      || (app.isPackaged && app.getLoginItemSettings().wasOpenedAtLogin)),
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false },
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl && !app.isPackaged) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
  win.on('closed', () => { win = null; });
  // 关窗 = 隐藏到托盘（调度器继续自动发布）；真正退出走托盘菜单「退出」
  win.on('close', (e) => {
    if (!quitting && !process.argv.includes('--smoke-pipeline')) {
      e.preventDefault();
      win?.hide();
    }
  });
}

function send(channel: string, payload: unknown): void {
  win?.webContents.send(channel, payload);
}

/** 自动发布事件 → 渲染层（模块级：registerIpc 与调度器共用） */
const pubEmit = (e: PubEvent): void => send('forge:pub-event', e);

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

  // —— AI 策划对话（流式：增量经 forge:chat-delta 推给渲染层）——
  const chatSessions = new Map<string, ChatSession>();  // chat-new 的内存态；首条消息发出后才落盘
  let chatCtrl: AbortController | null = null;

  ipcMain.handle('forge:chat-new', () => {
    const s = newChatSession();
    chatSessions.set(s.id, s);
    return s;
  });
  ipcMain.handle('forge:chat-sessions', () => listChatSessions());
  ipcMain.handle('forge:chat-delete', (_e, id: string) => {
    const key = String(id ?? '');
    deleteChatSession(key);
    chatSessions.delete(key);
    return { ok: true };
  });
  ipcMain.handle('forge:chat-send', async (_e, sessionId: string, text: string) => {
    assertAuthed();
    if (chatCtrl) return { ok: false, error: '上一条回复还在生成中，请稍候或点停止' };
    const content = String(text ?? '').trim();
    if (!content) return { ok: false, error: '消息为空' };
    const id = String(sessionId ?? '');
    const session = chatSessions.get(id) ?? loadChatSession(id);
    if (!session) return { ok: false, error: '会话不存在，请新建对话' };
    chatSessions.set(id, session);

    const now = new Date().toISOString();
    session.messages.push({ role: 'user', content, at: now });
    if (session.title === '新对话') session.title = chatTitle(content);
    session.updatedAt = now;
    saveChatSession(session);   // 用户消息先落盘，防中途崩溃丢失

    send('forge:chat-delta', { sessionId: id });   // 开始信号：渲染层进入流式态
    let acc = '';
    chatCtrl = new AbortController();
    try {
      const full = await chatStream(loadSettings(), buildChatContext(session.messages), {
        signal: chatCtrl.signal,
        onDelta: (d) => { acc += d; send('forge:chat-delta', { sessionId: id, delta: d }); },
      });
      const at = new Date().toISOString();
      session.messages.push({ role: 'assistant', content: full, at });
      session.updatedAt = at;
      saveChatSession(session);
      send('forge:chat-delta', { sessionId: id, done: true });
      return { ok: true };
    } catch (e) {
      const msg = (e as Error).message || String(e);
      if (acc.trim()) {
        // 已收到部分内容（如用户手动停止）：保留落盘，不算失败
        const at = new Date().toISOString();
        session.messages.push({ role: 'assistant', content: acc, at });
        session.updatedAt = at;
        saveChatSession(session);
        send('forge:chat-delta', { sessionId: id, done: true });
        return { ok: true };
      }
      send('forge:chat-delta', { sessionId: id, error: msg });
      return { ok: false, error: msg };
    } finally {
      chatCtrl = null;
    }
  });
  ipcMain.on('forge:chat-cancel', () => chatCtrl?.abort());

  // —— 视频号多账号自动发布 ——
  ipcMain.handle('forge:pub-list-accounts', () => pubListAccounts());
  ipcMain.handle('forge:pub-add-account', async () => {
    assertAuthed();
    return pubAddAccount();
  });
  ipcMain.handle('forge:pub-check-account', async (_e, id: string) => {
    assertAuthed();
    return pubCheckAccount(String(id ?? ''));
  });
  ipcMain.handle('forge:pub-rename-account', (_e, id: string, name: string) => {
    pubRenameAccount(String(id ?? ''), String(name ?? ''));
    return { ok: true };
  });
  ipcMain.handle('forge:pub-remove-account', async (_e, id: string) => {
    const key = String(id ?? '');
    pubRemoveTasksOfAccount(key);   // 连带删除该账号的计划任务
    await pubRemoveAccount(key);
    return { ok: true };
  });
  ipcMain.handle('forge:pub-list-tasks', () => pubListTasks());
  ipcMain.handle('forge:pub-create-task', (_e, input: PubTaskInput) => {
    assertAuthed();
    const acc = pubAccountOf(String(input?.accountId ?? ''));
    if (!acc) throw new Error('请先绑定视频号账号');
    if (!String(input?.description ?? '').trim()) throw new Error('请填写标题和描述');
    // 成片校验：必须在作品库 projects 根下且真实存在
    const path = require('node:path') as typeof import('node:path');
    const fs = require('node:fs') as typeof import('node:fs');
    const root = path.resolve(path.join(app.getPath('userData'), 'projects'));
    const dir = path.resolve(String(input.projectDir ?? ''));
    if (!dir.startsWith(root + path.sep)) throw new Error('项目路径不在作品库内');
    const video = path.resolve(String(input.videoPath ?? ''));
    if (!video.startsWith(dir + path.sep) || !fs.existsSync(video)) {
      throw new Error('成片文件不存在，请先确认该项目已生成 final.mp4');
    }
    // 封面可选：提供了就必须在项目目录内且存在
    let cover = '';
    if (String(input.coverPath ?? '').trim()) {
      cover = path.resolve(String(input.coverPath));
      if (!cover.startsWith(dir + path.sep) || !fs.existsSync(cover)) {
        throw new Error('封面文件不存在，请确认该项目已生成封面（或清空封面重试）');
      }
    }
    const task = pubCreateTask({ ...input, accountId: acc.id, projectDir: dir, videoPath: video, coverPath: cover || undefined });
    if (task.immediate) {
      // 立即发布：建完即跑；账号忙时保持 pending 由调度器接管
      void pubExecuteNow(task, pubEmit).catch((e) => {
        pubEmit({ taskId: task.id, accountId: task.accountId, status: 'pending', message: (e as Error).message });
      });
    }
    return task;
  });
  ipcMain.handle('forge:pub-create-series', (_e, input: PubSeriesInput) => {
    assertAuthed();
    const acc = pubAccountOf(String(input?.accountId ?? ''));
    if (!acc) throw new Error('请先绑定视频号账号');
    // 逐个校验作品目录与成片（与单条任务同一约束）
    const path = require('node:path') as typeof import('node:path');
    const fs = require('node:fs') as typeof import('node:fs');
    const root = path.resolve(path.join(app.getPath('userData'), 'projects'));
    const items = (Array.isArray(input?.items) ? input.items : []).map(it => {
      const dir = path.resolve(String(it?.projectDir ?? ''));
      if (!dir.startsWith(root + path.sep)) throw new Error('项目路径不在作品库内');
      const video = path.resolve(String(it?.videoPath ?? ''));
      if (!video.startsWith(dir + path.sep) || !fs.existsSync(video)) {
        throw new Error(`成片不存在：${path.basename(dir)}（请确认该项目已生成 final.mp4）`);
      }
      let cover = '';
      if (String(it?.coverPath ?? '').trim()) {
        cover = path.resolve(String(it.coverPath));
        if (!cover.startsWith(dir + path.sep) || !fs.existsSync(cover)) cover = '';   // 封面缺失降级默认，不拦系列
      }
      return { projectDir: dir, videoPath: video, coverPath: cover || undefined };
    });
    return createSeries({ ...input, accountId: acc.id, items });
  });
  ipcMain.handle('forge:pub-update-task', (_e, id: string, patch: Record<string, unknown>) =>
    pubUpdateTask(String(id ?? ''), patch ?? {}));
  ipcMain.handle('forge:pub-cancel-task', (_e, id: string) => {
    pubCancelTask(String(id ?? ''));
    return { ok: true };
  });
  ipcMain.handle('forge:pub-retry-task', (_e, id: string) => {
    assertAuthed();
    const t = pubRetryTask(String(id ?? ''));
    void pubExecuteNow(t, pubEmit).catch((e) => {
      pubEmit({ taskId: t.id, accountId: t.accountId, status: 'pending', message: (e as Error).message });
    });
    return t;
  });
  ipcMain.handle('forge:pub-run-now', (_e, id: string) => {
    assertAuthed();
    const t = pubTaskOf(String(id ?? ''));
    if (!t) throw new Error('任务不存在');
    if (t.status !== 'pending') throw new Error('仅待发布任务可立即执行');
    pubSetStatus(t.id, 'pending', { scheduleAt: new Date().toISOString(), immediate: true, error: undefined });
    void pubExecuteNow(t, pubEmit).catch((e) => {
      pubEmit({ taskId: t.id, accountId: t.accountId, status: 'pending', message: (e as Error).message });
    });
    return { ok: true };
  });
  ipcMain.handle('forge:pub-task-logs', (_e, id: string) => taskLogsDir(String(id ?? '')));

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

  // —— 封面工坊（多模板底图 + 标题压字）——
  ipcMain.handle('forge:list-cover-templates', () => {
    const { COVER_TEMPLATES } = require('./coverTemplates') as typeof import('./coverTemplates');
    return COVER_TEMPLATES as import('../shared/types').CoverTemplateDef[];
  });
  ipcMain.handle('forge:get-cover-spec', (_e, dir: string) => {
    const d = assertProjectDir(dir);
    const { readCoverSpec, listShotImages, coverPath } = require('./pipeline/cover') as typeof import('./pipeline/cover');
    return { spec: readCoverSpec(d), shots: listShotImages(d), coverPath: coverPath(d) };
  });
  ipcMain.handle('forge:save-cover-spec', (_e, dir: string, spec: import('../shared/types').CoverSpec) => {
    const { saveCoverSpec } = require('./pipeline/cover') as typeof import('./pipeline/cover');
    saveCoverSpec(assertProjectDir(dir), spec);
    return { ok: true };
  });
  ipcMain.handle('forge:suggest-cover-titles', async (_e, dir: string) => {
    assertAuthed();
    const { suggestCoverTitles } = await import('./pipeline/cover');
    return suggestCoverTitles(assertProjectDir(dir));
  });
  ipcMain.handle('forge:generate-cover', async (_e, dir: string, spec: import('../shared/types').CoverSpec, imageModelId: string) => {
    assertAuthed();
    const { generateCover } = await import('./pipeline/cover');
    return { coverPath: await generateCover(assertProjectDir(dir), spec, String(imageModelId ?? '')) };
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
      const result = await runProject({ templateId, topic, voiceId: 'zh_male_qingcang_uranus_bigtts',
        imageModelId: 'doubao-seedream-5-0-flash-260915',
        coverTemplateId: argOf('--no-cover') ? undefined : 'ink-gold' }, e => {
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

// —— 字幕重对齐：electron . --realign --dir "<项目目录>" ——
// 已有 narration.mp3/txt + storyboard.json 的项目，用新对齐算法免费重出 subtitles.srt 并重渲染成片
// （不重跑写稿/配音/生图，零计费）；适用于修复旧视频漂移的字幕时间轴
if (process.argv.includes('--realign')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const dir = argOf('--dir') ?? '';
  void app.whenReady().then(async () => {
    try {
      const { readFileSync, writeFileSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { transcribe } = await import('./pipeline/align');
      const { buildSubtitles, } = await import('./pipeline/subtitles');
      const { splitShots } = await import('./pipeline/storyboard');
      const { renderVideo } = await import('./pipeline/render');
      const { ffmpegBin } = await import('./binPaths');

      const audio = join(dir, 'narration.mp3');
      const script = readFileSync(join(dir, 'narration.txt'), 'utf8');
      console.log('[realign] 本地转写并对齐…');
      const coli = await transcribe(audio);
      const track = buildSubtitles(script, coli);
      writeFileSync(join(dir, 'subtitles.srt'), track.srt, 'utf8');
      console.log(`[realign] 字幕完成（${track.cues.length} 条，音频 ${coli.duration.toFixed(1)}s）`);

      const sb = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8')) as
        { shots: { id: string; start: number; end: number }[] };
      const fps = 30;
      const videoDuration = (Math.ceil(coli.duration * fps) + 2) / fps;
      // 镜头画面（anchor/visual）不动，只按新字幕时间重排镜头边界；配图按管线命名规则从 id 推导
      // （storyboard.json 落盘于配图之前，shots 里本就没有 image 字段）
      const ranges = splitShots(track.cues, coli.duration, sb.shots.length);
      const shots = sb.shots.map((s, i) => {
        const r = ranges[Math.min(i, ranges.length - 1)];
        return { id: s.id, start: r.start, end: r.end, zoomIn: i % 2 === 0, pivotY: 0.5, image: join(dir, `${s.id}.png`) };
      });
      shots[shots.length - 1].end = videoDuration;
      console.log('[realign] 重渲染成片…');
      const buf = await renderVideo({
        width: 1080, height: 1920, fps, duration: videoDuration, shots, cues: track.cues,
      }, (pct, m) => console.log(`[render] ${m}`));
      const videoPath = join(dir, 'video.mp4');
      writeFileSync(videoPath, buf);
      const { spawnSync } = await import('node:child_process');
      const finalPath = join(dir, 'final.mp4');
      const mux = spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-i', videoPath, '-i', audio,
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalPath],
        { encoding: 'utf8', timeout: 600_000 });
      if (mux.status !== 0) throw new Error(`混流失败：${(mux.stderr || '').slice(-200)}`);
      console.log('REALIGN OK ->', finalPath);
      app.exit(0);
    } catch (e) {
      console.error('REALIGN FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 断点续跑：electron . --finish --dir "<项目目录>" ——
// 中途断掉的项目（写稿/配音/对齐已完成，缺图/封面/成片）：只补缺的分镜图与封面再渲染，零重复计费
if (process.argv.includes('--finish')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const dir = argOf('--dir') ?? '';
  const imageModelId = argOf('--img') ?? 'doubao-seedream-5-0-flash-260915';
  void app.whenReady().then(async () => {
    try {
      const { readFileSync, writeFileSync, existsSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { spawnSync } = await import('node:child_process');
      const { loadSettings } = await import('./store');
      const { transcribe } = await import('./pipeline/align');
      const { buildSubtitles } = await import('./pipeline/subtitles');
      const { splitShots } = await import('./pipeline/storyboard');
      const { generateImage } = await import('./pipeline/images');
      const { autoCover } = await import('./pipeline/cover');
      const { renderVideo } = await import('./pipeline/render');
      const { ffmpegBin } = await import('./binPaths');

      const audio = join(dir, 'narration.mp3');
      const script = readFileSync(join(dir, 'narration.txt'), 'utf8');
      const sb = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8')) as
        { shots: { id: string; anchor: string; visual: string }[] };
      const settings = loadSettings();
      console.log(`[finish] 项目 ${sb.shots.length} 镜，检查缺图…`);
      for (const s of sb.shots) {
        const file = join(dir, `${s.id}.png`);
        if (existsSync(file)) continue;
        console.log(`[finish] 补图 ${s.id}…`);
        await generateImage(settings, imageModelId, s.visual, file);
      }
      if (!existsSync(join(dir, 'cover.png'))) {
        console.log('[finish] 补封面…');
        await autoCover(dir, { templateId: 'ink-gold', imageModelId }).catch(e =>
          console.log('[finish] 封面失败（不阻塞成片）：', (e as Error).message));
      }
      console.log('[finish] 本地转写并对齐…');
      const coli = await transcribe(audio);
      const track = buildSubtitles(script, coli);
      writeFileSync(join(dir, 'subtitles.srt'), track.srt, 'utf8');
      const fps = 30;
      const videoDuration = (Math.ceil(coli.duration * fps) + 2) / fps;
      const ranges = splitShots(track.cues, coli.duration, sb.shots.length);
      const shots = sb.shots.map((s, i) => {
        const r = ranges[Math.min(i, ranges.length - 1)];
        return { id: s.id, start: r.start, end: r.end, zoomIn: i % 2 === 0, pivotY: 0.5, image: join(dir, `${s.id}.png`) };
      });
      shots[shots.length - 1].end = videoDuration;
      console.log('[finish] 渲染成片…');
      const buf = await renderVideo({
        width: 1080, height: 1920, fps, duration: videoDuration, shots, cues: track.cues,
      }, (pct, m) => console.log(`[render] ${m}`));
      writeFileSync(join(dir, 'video.mp4'), buf);
      const finalPath = join(dir, 'final.mp4');
      const mux = spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-i', join(dir, 'video.mp4'), '-i', audio,
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalPath],
        { encoding: 'utf8', timeout: 600_000 });
      if (mux.status !== 0) throw new Error(`混流失败：${(mux.stderr || '').slice(-200)}`);
      console.log('FINISH OK ->', finalPath);
      app.exit(0);
    } catch (e) {
      console.error('FINISH FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 绑定补录 CLI：electron . --bind --partition persist:wxacc-<id> --name "<备注名>" [--show] ——
// 绑定窗超时但分区里已登录的场景：直接探测分区登录态并注册账号（写 wx-accounts.json）
if (process.argv.includes('--bind')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  // ⚠️ --partition 带值会让 Electron 进程秒退（exit 127，疑似命令行解析冲突），改走环境变量
  const partition = process.env.REELBOOK_BIND_PARTITION ?? argOf('--partition') ?? '';
  const name = process.env.REELBOOK_BIND_NAME ?? argOf('--name') ?? '';
  const show = process.argv.includes('--show');
  const windowMin = Number(process.env.REELBOOK_BIND_WINDOW_MIN ?? (show ? 5 : 2));
  void app.whenReady().then(async () => {
    try {
      const { applyUa, webPrefs, CHAN_HOME, LOGIN_PROBE, NICK_PROBE, looksLoggedIn, parseProbe, sleep, registerAccount } =
        await import('./publish/accounts');
      const { BrowserWindow } = await import('electron');
      applyUa(partition);
      const win = new BrowserWindow({
        show, width: 1080, height: 760, title: '登录检测中…', autoHideMenuBar: true,
        webPreferences: webPrefs(partition),
      });
      win.setMenuBarVisibility(false);
      void win.loadURL(CHAN_HOME);
      let ok = false, nick = '';
      const deadline = Date.now() + windowMin * 60_000;
      while (Date.now() < deadline && !win.isDestroyed()) {
        await sleep(2000);
        if (win.isDestroyed()) break;
        try {
          const p = parseProbe(await win.webContents.executeJavaScript(LOGIN_PROBE, true));
          if (looksLoggedIn(p)) {
            ok = true;
            try { nick = await win.webContents.executeJavaScript(NICK_PROBE, true); } catch { /* 忽略 */ }
            break;
          }
        } catch { /* 跳转中 */ }
      }
      if (!win.isDestroyed()) win.destroy();
      if (!ok) throw new Error('分区未检测到登录态（请先在绑定窗完成扫码，或用 --show 重试）');
      const id = partition.replace('persist:wxacc-', '');
      const acc = registerAccount(id, partition, nick || name);
      console.log('BIND OK', JSON.stringify(acc));
      app.exit(0);
    } catch (e) {
      console.error('BIND FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 批量系列 CLI：electron . --pub-series --input <json 文件> ——
// JSON = PubSeriesInput（accountId/items/startDate/startTime/dailyCount/intervalMin），
// items 顺序即发布顺序；直接调 createSeries 展开任务队列（dev 实例需重启后调度器才可见新任务）
if (process.argv.includes('--pub-series')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const inputPath = argOf('--input') ?? '';
  void app.whenReady().then(async () => {
    try {
      const { readFileSync } = await import('node:fs');
      const input = JSON.parse(readFileSync(inputPath, 'utf8')) as import('../shared/types').PubSeriesInput;
      const { createSeries } = await import('./publish/series');
      const s = createSeries(input);
      console.log(`SERIES OK ${s.taskIds.length} 条任务，${s.startDate} ${s.startTime} 起`);
      console.log('首3条:', s.titles.slice(0, 3).join(' | '));
      console.log('末3条:', s.titles.slice(-3).join(' | '));
      app.exit(0);
    } catch (e) {
      console.error('SERIES FAIL', (e as Error).message);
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

// —— AI 策划对话冒烟：electron . --smoke-chat ——
// 两轮真实对话（费用几分钱），验证 SSE 流式、多轮上下文、选题卡解析与会话落盘
if (process.argv.includes('--smoke-chat')) {
  void app.whenReady().then(async () => {
    try {
      const { saveSettings, loadSettings } = await import('./store');
      const base = loadSettings();
      await saveSettings({ ...base, arkApiKey: base.arkApiKey || process.env.ARK_API_KEY || '' });
      const s = loadSettings();
      if (!s.arkApiKey) throw new Error('缺少方舟 Key（设置 ARK_API_KEY 环境变量，或已在设置页保存）');
      const { extractTopicCards } = await import('../shared/topicCard');
      const session = newChatSession();
      const turns = [
        '我想做一期郑和下西洋的短视频，不知道从哪个角度切入，帮我拆一拆',
        '就按你推荐的方向出一张选题卡，重点放在宝船与航海技术',
      ];
      for (let i = 0; i < turns.length; i++) {
        session.messages.push({ role: 'user', content: turns[i], at: new Date().toISOString() });
        process.stdout.write(`\n[第${i + 1}轮 用户] ${turns[i]}\n[AI] `);
        let shown = 0;
        const full = await chatStream(s, buildChatContext(session.messages), {
          onDelta: (d) => {
            shown += [...d].length;
            if (shown <= 120) process.stdout.write(d);   // 只打印开头 120 字验证流式到达
          },
        });
        session.messages.push({ role: 'assistant', content: full, at: new Date().toISOString() });
        process.stdout.write(`…（本轮共 ${[...full].length} 字）\n`);
        const cards = extractTopicCards(full);
        if (cards.length) console.log(`CARD[${cards.length}]:`, JSON.stringify(cards[cards.length - 1]).slice(0, 400));
      }
      saveChatSession(session);
      console.log('CHAT SMOKE OK ->', session.id);
      app.exit(0);
    } catch (e) {
      console.error('CHAT SMOKE FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 单条发布同步 CLI：electron . --pub-once --task-id <id> ——
// 直接调 runner.runTask 同步执行，日志实时打 stdout（比调度器盲等可诊断）
if (process.argv.includes('--pub-once')) {
  const argOf = (name: string): string | undefined => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const taskId = argOf('--taskId') ?? argOf('--task-id') ?? '';
  void app.whenReady().then(async () => {
    try {
      const plans = await import('./publish/plans');
      const task = plans.taskOf(taskId);
      if (!task) throw new Error('任务不存在: ' + taskId);
      plans.setStatus(taskId, 'pending');
      const { runTask } = await import('./publish/runner');
      const result = await runTask(task, e => {
        if (e.status === 'publishing') console.log('[step]', e.message);
        else console.log('[event]', e.status, e.message ?? '');
      });
      plans.setStatus(taskId, result.ok ? 'done' : 'failed', {
        resultNote: result.note ?? '', error: result.ok ? undefined : result.error ?? '',
        finishedAt: new Date().toISOString(),
      });
      console.log(result.ok ? 'PUB-ONCE OK' : 'PUB-ONCE FAIL', result.ok ? result.note ?? '' : result.error ?? '');
      app.exit(result.ok ? 0 : 1);
    } catch (e) {
      console.error('PUB-ONCE ERROR', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 账号身份核查 CLI：REELBOOK_BIND_PARTITION=persist:wxacc-<id> electron . --whoami [--create-probe] ——
// 打开分区页面抓视频号 ID/昵称，验证登录身份（防绑错号）；--create-probe = 直达发表页抓上传控件渲染
if (process.argv.includes('--whoami')) {
  void app.whenReady().then(async () => {
    try {
      const { applyUa, webPrefs, sleep } = await import('./publish/accounts');
      const { BrowserWindow } = await import('electron');
      const partition = process.env.REELBOOK_BIND_PARTITION ?? '';
      const probeCreate = process.argv.includes('--create-probe');
      applyUa(partition);
      const win = new BrowserWindow({ show: false, width: 1920, height: 1080, webPreferences: webPrefs(partition) });
      await win.loadURL(process.env.REELBOOK_PROBE_URL || (probeCreate ? 'https://channels.weixin.qq.com/platform/post/create' : 'https://channels.weixin.qq.com/platform'));
      await sleep(probeCreate ? 12000 : 9000);
      const info = await win.webContents.executeJavaScript(
        `(() => {
          const app = document.querySelector('WUJIE-APP');
          const body = app && app.shadowRoot ? app.shadowRoot.querySelector('body') : null;
          const t = body ? (body.innerText || '') : (document.body ? document.body.innerText : '');
          const id = (t.match(/视频号ID[::]\\s*([a-zA-Z0-9]+)/) || [])[1] || '';
          const fi = app && app.shadowRoot ? app.shadowRoot.querySelectorAll('input[type=file]').length : 0;
          return JSON.stringify({ url: location.href.slice(0, 60), id, fi, head: t.slice(0, 240) });
        })()`, true).catch(e => JSON.stringify({ error: e.message }));
      if (!win.isDestroyed()) win.destroy();
      console.log('WHOAMI', info);
      app.exit(0);
    } catch (e) {
      console.error('WHOAMI FAIL', (e as Error).message);
      app.exit(1);
    }
  });
}

// —— 启动冒烟：electron . --smoke-boot ——
// 不发起任何网络/计费请求：验证主进程全部模块加载、IPC 注册、调度器初始化与渲染层加载
if (process.argv.includes('--smoke-boot')) {
  void app.whenReady().then(async () => {
    try {
      // 给渲染层一点加载时间（隐藏窗口同时验证 index.html 资源可达）
      await new Promise(r => setTimeout(r, 3000));
      console.log('BOOT SMOKE OK');
      app.exit(0);
    } catch (e) {
      console.error('BOOT SMOKE FAIL', (e as Error).message);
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
  startScheduler(pubEmit);   // 定时发布调度随应用启动（应用关闭期间错过的任务会被标 missed）
  createWindow();
  createTray();
  // 开机自启（仅打包正式版默认开启；开机 --hidden 静默启动，托盘常驻后台发布）
  if (app.isPackaged) {
    try {
      app.setLoginItemSettings({ openAtLogin: true, path: process.execPath, args: ['--hidden'] });
    } catch { /* 自启注册失败不阻塞 */ }
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('before-quit', () => { quitting = true; });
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
