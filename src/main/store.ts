// 设置存储：Key 用 Electron safeStorage 加密（Windows 即 DPAPI），失败时降级明文并警告
import { app, safeStorage } from 'electron';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Settings } from '../shared/types';

const DEFAULTS: Settings = {
  arkApiKey: '',
  speechApiKey: '',
  llmModel: 'doubao-seed-2-1-pro-260915',
  arkBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
};

let cache: Settings | null = null;

function file(): string {
  return join(app.getPath('userData'), 'settings.json');
}

interface Stored extends Settings { __enc?: { ark: string; speech: string } }

export function loadSettings(): Settings {
  if (cache) return cache;
  let out: Settings = { ...DEFAULTS };
  try {
    if (existsSync(file())) {
      const stored = JSON.parse(readFileSync(file(), 'utf8')) as Stored;
      out.llmModel = stored.llmModel || DEFAULTS.llmModel;
      out.arkBaseUrl = stored.arkBaseUrl || DEFAULTS.arkBaseUrl;
      if (stored.__enc && safeStorage.isEncryptionAvailable()) {
        out.arkApiKey = safeStorage.decryptString(Buffer.from(stored.__enc.ark, 'base64'));
        out.speechApiKey = safeStorage.decryptString(Buffer.from(stored.__enc.speech, 'base64'));
      } else {
        out.arkApiKey = stored.arkApiKey || '';
        out.speechApiKey = stored.speechApiKey || '';
      }
    }
  } catch { /* 损坏则回默认 */ }
  cache = out;
  return out;
}

export function saveSettings(next: Settings): { ok: boolean; warning?: string } {
  const base: Stored = { llmModel: next.llmModel, arkBaseUrl: next.arkBaseUrl, arkApiKey: '', speechApiKey: '' };
  let warning: string | undefined;
  if (safeStorage.isEncryptionAvailable()) {
    base.__enc = {
      ark: safeStorage.encryptString(next.arkApiKey).toString('base64'),
      speech: safeStorage.encryptString(next.speechApiKey).toString('base64'),
    };
  } else {
    base.arkApiKey = next.arkApiKey;
    base.speechApiKey = next.speechApiKey;
    warning = '系统不支持凭据加密，Key 以明文保存在本地设置文件中';
  }
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(file(), JSON.stringify(base, null, 2), 'utf8');
  cache = next;
  return { ok: true, warning };
}
