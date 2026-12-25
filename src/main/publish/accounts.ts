// 视频号账号管理：每账号一个独立持久分区（persist:wxacc-<id>），
// 绑定窗（可见扫码）与执行窗（隐藏）共用同一分区 = 浏览器级隔离，登录态重启不丢。
import { BrowserWindow, app, session } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { WxAccount } from '../../shared/types';

export const CHAN_HOME = 'https://channels.weixin.qq.com/';

/** 纯 Chrome UA：去掉 Electron 标识，降低风控特征 */
export const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

function file(): string {
  return join(app.getPath('userData'), 'wx-accounts.json');
}

let cache: WxAccount[] | null = null;

export function listAccounts(): WxAccount[] {
  if (cache) return cache;
  try {
    cache = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) as WxAccount[] : [];
  } catch { cache = []; }
  return cache;
}

function save(): void {
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(file(), JSON.stringify(listAccounts(), null, 2), 'utf8');
}

export function accountOf(id: string): WxAccount | undefined {
  return listAccounts().find(a => a.id === id);
}

export function setAccountStatus(id: string, status: WxAccount['status']): void {
  const acc = accountOf(id);
  if (acc && acc.status !== status) { acc.status = status; save(); }
}

export function renameAccount(id: string, name: string): void {
  const acc = accountOf(id);
  if (!acc) throw new Error('账号不存在');
  acc.name = name.trim().slice(0, 30) || acc.name;
  save();
}

/** 各窗口公共 webPreferences（分区隔离 + 隐藏窗口不被节流） */
export function webPrefs(partition: string): Electron.WebPreferences {
  return {
    partition,
    contextIsolation: true,
    nodeIntegration: false,
    backgroundThrottling: false,
  };
}

/** 分区会话统一伪装 UA（本应用运行期内生效；persist 分区重启后重设即可） */
export function applyUa(partition: string): void {
  session.fromPartition(partition).setUserAgent(BROWSER_UA);
}

// —— 登录态探测：已登录控制台含「发视频/数据中心/内容管理」等特征，登录页 URL 带 login ——

const LOGIN_PROBE = `(() => {
  const t = document.body ? document.body.innerText : '';
  const hits = ['发视频', '发表视频', '数据中心', '内容管理', '创作中心', '互动管理'].filter(k => t.includes(k));
  return JSON.stringify({ url: location.href, host: location.host, hits });
})()`;

export { LOGIN_PROBE, NICK_PROBE, parseProbe };

function parseProbe(raw: string): { url: string; host: string; hits: string[] } {
  try { return JSON.parse(raw); } catch { return { url: '', host: '', hits: [] }; }
}

export function looksLoggedIn(p: { url: string; host: string; hits: string[] }): boolean {
  // 新版控制台改版后旧关键词可能全不命中：URL 含 /platform（登录后跳转的强特征）单独即可判定
  return p.host === 'channels.weixin.qq.com' && !p.url.includes('login')
    && (p.hits.length > 0 || /\/platform|\/post\//.test(p.url));
}

/** 尽力抓控制台昵称（选择器未知，多路猜测；失败返回空串由调用方兜底命名） */
const NICK_PROBE = `(() => {
  const els = document.querySelectorAll('[class*="nick"], [class*="Nick"], [class*="name"]');
  for (const el of els) {
    const t = (el.textContent || '').trim();
    if (t && t.length >= 2 && t.length <= 20 && !/视频号|助手|创作|管理/.test(t)) return t;
  }
  return '';
})()`;

export const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

let binding = false;   // 同时只允许一个绑定窗

/** 打开可见绑定窗，轮询检测扫码登录成功（最长 5 分钟），成功即注册账号 */
export async function addAccount(): Promise<{ ok: boolean; account?: WxAccount; message?: string }> {
  if (binding) return { ok: false, message: '已有绑定窗口在进行中' };
  binding = true;
  const id = randomUUID();
  const partition = `persist:wxacc-${id}`;
  applyUa(partition);
  const win = new BrowserWindow({
    width: 1080, height: 760,
    title: '绑定视频号：微信扫码登录后本窗口自动关闭',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: webPrefs(partition),
  });
  win.setMenuBarVisibility(false);
  void win.loadURL(CHAN_HOME);

  let loggedIn = false;
  let nick = '';
  const deadline = Date.now() + 5 * 60_000;
  try {
    while (Date.now() < deadline && !win.isDestroyed()) {
      await sleep(1500);
      if (win.isDestroyed()) break;
      try {
        const p = parseProbe(await win.webContents.executeJavaScript(LOGIN_PROBE, true));
        if (looksLoggedIn(p)) {
          loggedIn = true;
          try { nick = await win.webContents.executeJavaScript(NICK_PROBE, true); } catch { /* 忽略 */ }
          break;
        }
      } catch { /* 跳转中执行失败属正常 */ }
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
    binding = false;
  }

  if (!loggedIn) return { ok: false, message: '未检测到登录成功（超时或窗口被关闭），可重试' };
  const acc: WxAccount = {
    id, partition, boundAt: new Date().toISOString(), status: 'bound',
    name: (nick || '').trim() || `视频号 ${new Date().toISOString().slice(5, 16).replace('T', ' ')}`,
  };
  listAccounts().push(acc);
  save();
  return { ok: true, account: acc };
}

/** 重新检测登录态：隐藏窗口打开主页看特征，回写 status */
export async function checkAccount(id: string): Promise<WxAccount> {
  const acc = accountOf(id);
  if (!acc) throw new Error('账号不存在');
  acc.status = 'checking';
  save();
  applyUa(acc.partition);
  const win = new BrowserWindow({ show: false, width: 800, height: 600, webPreferences: webPrefs(acc.partition) });
  try {
    await win.loadURL(CHAN_HOME);
    await sleep(5000);   // 等登录跳转与渲染
    const p = parseProbe(await win.webContents.executeJavaScript(LOGIN_PROBE, true));
    acc.status = looksLoggedIn(p) ? 'bound' : 'unbound';
  } catch {
    acc.status = 'unbound';
  } finally {
    if (!win.isDestroyed()) win.destroy();
    save();
  }
  return acc;
}

/** 删除账号：清分区存储 + 移除记录（其计划任务由调用方先行删除） */
export async function removeAccount(id: string): Promise<void> {
  const acc = accountOf(id);
  if (acc) {
    try { await session.fromPartition(acc.partition).clearStorageData(); } catch { /* 清理失败不阻塞删除 */ }
  }
  cache = listAccounts().filter(a => a.id !== id);
  save();
}

/** 注册/补录账号（--bind CLI 用）：分区已登录时直接落账，不经过绑定窗轮询 */
export function registerAccount(id: string, partition: string, name: string): WxAccount {
  const acc: WxAccount = {
    id, partition, boundAt: new Date().toISOString(), status: 'bound',
    name: (name || '').trim().slice(0, 30) || `视频号 ${id.slice(0, 8)}`,
  };
  const list = listAccounts();
  const i = list.findIndex(a => a.id === id);
  if (i >= 0) list[i] = acc; else list.push(acc);
  save();
  return acc;
}
