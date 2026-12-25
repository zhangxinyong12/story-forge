// AI 策划会话存储：userData/chats/<id>.json（本地 JSON，与 projects 同级，无数据库）
import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ChatSession } from '../../shared/types';

function dir(): string {
  return join(app.getPath('userData'), 'chats');
}

/** 会话 id 只允许字母数字连字符（来自渲染层，防路径穿越） */
function assertSafeId(id: string): void {
  if (!/^[A-Za-z0-9-]+$/.test(id)) throw new Error('非法会话 id');
}

export function newSession(): ChatSession {
  const now = new Date().toISOString();
  return { id: randomUUID(), title: '新对话', createdAt: now, updatedAt: now, messages: [] };
}

/** 已发过消息的会话才落盘，列表按最近更新排序 */
export function listSessions(): ChatSession[] {
  const root = dir();
  if (!existsSync(root)) return [];
  const out: ChatSession[] = [];
  for (const name of readdirSync(root)) {
    if (!name.endsWith('.json')) continue;
    try {
      const s = JSON.parse(readFileSync(join(root, name), 'utf8')) as ChatSession;
      if (s?.id && Array.isArray(s.messages) && s.messages.length > 0) out.push(s);
    } catch { /* 单个损坏文件跳过，不拖垮列表 */ }
  }
  out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export function loadSession(id: string): ChatSession | null {
  assertSafeId(id);
  try {
    const s = JSON.parse(readFileSync(join(dir(), `${id}.json`), 'utf8')) as ChatSession;
    return s?.id === id && Array.isArray(s.messages) ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(s: ChatSession): void {
  assertSafeId(s.id);
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), `${s.id}.json`), JSON.stringify(s, null, 2), 'utf8');
}

export function deleteSession(id: string): void {
  assertSafeId(id);
  rmSync(join(dir(), `${id}.json`), { force: true });
}

/** 会话标题 = 首条用户消息截断 */
export function sessionTitle(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return '新对话';
  return [...t].length > 18 ? [...t].slice(0, 18).join('') + '…' : t;
}
