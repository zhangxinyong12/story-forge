// 发布计划任务存储：userData/wx-plans.json（单文件，任务量小）
import { app } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { PubStatus, PubTask, PubTaskInput } from '../../shared/types';

function file(): string {
  return join(app.getPath('userData'), 'wx-plans.json');
}

let cache: PubTask[] | null = null;

export function listTasks(): PubTask[] {
  if (cache) return cache;
  try {
    cache = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) as PubTask[] : [];
  } catch { cache = []; }
  return cache;
}

function save(): void {
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(file(), JSON.stringify(listTasks(), null, 2), 'utf8');
}

/** 短标题清洗：中文/英文逗号 → 空格（视频号符号白名单不含逗号），压到 16 字 */
export function cleanTitle(raw: string): string {
  const t = raw.replace(/[，,]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, 16).join('');
}

export function taskOf(id: string): PubTask | undefined {
  return listTasks().find(t => t.id === id);
}

export function createTask(input: PubTaskInput): PubTask {
  const now = new Date().toISOString();
  const task: PubTask = {
    id: randomUUID(),
    accountId: input.accountId,
    projectDir: input.projectDir,
    videoPath: input.videoPath ?? '',
    coverPath: input.coverPath || undefined,
    title: cleanTitle(input.title),
    description: input.description.trim(),
    aiLabel: input.aiLabel || '含AI生成内容',
    immediate: Boolean(input.immediate),
    scheduleAt: input.immediate ? now : input.scheduleAt,
    status: 'pending',
    createdAt: now,
  };
  listTasks().push(task);
  save();
  return task;
}

const EDITABLE = new Set(['title', 'description', 'scheduleAt', 'aiLabel']);

/** 编辑待发布任务；已终态任务仅允许重置类变更走 setStatus/retry */
export function updateTask(id: string, patch: Record<string, unknown>): PubTask {
  const t = taskOf(id);
  if (!t) throw new Error('任务不存在');
  if (t.status !== 'pending') throw new Error('仅待发布状态可编辑');
  if (typeof patch.title === 'string') t.title = cleanTitle(patch.title);
  if (typeof patch.description === 'string') t.description = patch.description.trim();
  if (typeof patch.aiLabel === 'string') t.aiLabel = patch.aiLabel;
  if (typeof patch.scheduleAt === 'string' && EDITABLE.has('scheduleAt')) t.scheduleAt = patch.scheduleAt;
  save();
  return t;
}

export function setStatus(id: string, status: PubStatus, extra?: Partial<PubTask>): PubTask {
  const t = taskOf(id);
  if (!t) throw new Error('任务不存在');
  t.status = status;
  Object.assign(t, extra ?? {});
  save();
  return t;
}

export function cancelTask(id: string): void {
  const t = taskOf(id);
  if (!t) throw new Error('任务不存在');
  if (!['pending', 'missed', 'failed'].includes(t.status)) throw new Error(`当前状态（${t.status}）不可取消`);
  setStatus(id, 'cancelled', { finishedAt: new Date().toISOString() });
}

/** 失败/过期/取消 → 重排为立即执行 */
export function retryTask(id: string): PubTask {
  const t = taskOf(id);
  if (!t) throw new Error('任务不存在');
  if (!['failed', 'missed', 'cancelled'].includes(t.status)) throw new Error('仅失败/过期/已取消的任务可重试');
  return setStatus(id, 'pending', {
    scheduleAt: new Date().toISOString(),
    immediate: true,
    error: undefined,
    finishedAt: undefined,
    startedAt: undefined,
  });
}

export function removeTasksOfAccount(accountId: string): void {
  cache = listTasks().filter(t => t.accountId !== accountId);
  save();
}

/** 主进程内部补丁（系列回填等）；绕过状态限制，仅限可信内部调用 */
export function patchTask(id: string, fields: Partial<PubTask>): void {
  const t = taskOf(id);
  if (!t) return;
  Object.assign(t, fields);
  save();
}
