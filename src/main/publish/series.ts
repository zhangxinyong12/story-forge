// 批量系列计划：每天 N 条、同日相邻间隔 M 分钟，把一批作品按顺序展开成发布任务队列。
// 槽位语义：每天从「首条时刻」开始，第 k 条 = 首条时刻 + (k-1)×间隔；已过去的槽位跳过不占作品。
import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { PubSeries, PubSeriesInput, PubTask } from '../../shared/types';
import { cleanTitle, createTask, patchTask } from './plans';

function file(): string {
  return join(app.getPath('userData'), 'wx-series.json');
}

let cache: PubSeries[] | null = null;

export function listSeries(): PubSeries[] {
  if (cache) return cache;
  try {
    cache = existsSync(file()) ? JSON.parse(readFileSync(file(), 'utf8')) as PubSeries[] : [];
  } catch { cache = []; }
  return cache;
}

function save(): void {
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(file(), JSON.stringify(listSeries(), null, 2), 'utf8');
}

/** 每条文案：优先项目 publish.json 的视频号（sph）文案包，缺则主题兜底 */
function copyOf(projectDir: string): { title: string; description: string } {
  let topic = '';
  let body = '';
  try {
    const meta = JSON.parse(readFileSync(join(projectDir, 'project.json'), 'utf8')) as { topic?: string };
    topic = String(meta.topic ?? '');
  } catch { /* 旧项目无元数据 */ }
  try {
    const kits = JSON.parse(readFileSync(join(projectDir, 'publish.json'), 'utf8')) as Record<string, { texts?: string[] }>;
    body = String(kits?.sph?.texts?.[0] ?? '');
  } catch { /* 未生成文案包 */ }
  const description = body.trim() || topic || '（请在作品库先生成视频号文案，或编辑本任务描述）';
  const firstSentence = body ? body.split(/[。！？\n]/)[0] : topic;
  return { title: cleanTitle(firstSentence || topic || '未命名'), description };
}

export interface SeriesValidationError { message: string }

/** 校验 + 槽位计算 + 生成任务（一次性写入；任务默认 immediate=false，由执行器在到点前选择微信定时或直发） */
export function createSeries(input: PubSeriesInput): PubSeries {
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length === 0) throw new Error('请至少选择 1 个作品');
  if (items.length > 100) throw new Error('单批最多 100 个作品');
  const dailyCount = Math.round(Number(input.dailyCount));
  if (!Number.isFinite(dailyCount) || dailyCount < 1 || dailyCount > 10) throw new Error('每天条数需在 1~10 之间');
  const intervalMin = Math.round(Number(input.intervalMin));
  if (!Number.isFinite(intervalMin) || intervalMin < 10 || intervalMin > 720) throw new Error('间隔需在 10~720 分钟之间');

  const dateParts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(input.startDate ?? ''));
  const timeParts = /^(\d{1,2}):(\d{2})$/.exec(String(input.startTime ?? ''));
  if (!dateParts || !timeParts) throw new Error('开始日期或首条时刻格式不正确');
  const base = new Date(
    Number(dateParts[1]), Number(dateParts[2]) - 1, Number(dateParts[3]),
    Number(timeParts[1]), Number(timeParts[2]), 0, 0);
  if (Number.isNaN(base.getTime())) throw new Error('开始时间无法解析');

  // 槽位展开：过去时刻的槽位跳过（不占作品）；天数上限兜底防死循环
  const minTime = Date.now() + 2 * 60_000;
  const queue = [...items];
  const slots: { at: Date; item: { projectDir: string; videoPath: string; coverPath?: string } }[] = [];
  let day = new Date(base);
  let guard = 0;
  while (queue.length > 0 && guard++ < 400) {
    for (let k = 0; k < dailyCount && queue.length > 0; k++) {
      const at = new Date(day);
      at.setMinutes(day.getMinutes() + k * intervalMin);
      if (at.getTime() < minTime) continue;
      slots.push({ at, item: queue.shift()! });
    }
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1,
      base.getHours(), base.getMinutes(), 0, 0);
  }
  if (queue.length > 0) throw new Error('槽位展开异常（超过 400 天），请减少作品数量');

  const seriesId = randomUUID();
  const now = new Date().toISOString();
  const taskIds: string[] = [];
  const titles: string[] = [];
  slots.forEach((s, i) => {
    const copy = copyOf(s.item.projectDir);
    const task: PubTask = createTask({
      accountId: input.accountId,
      projectDir: s.item.projectDir,
      videoPath: s.item.videoPath,
      coverPath: s.item.coverPath,
      title: copy.title,
      description: copy.description,
      aiLabel: input.aiLabel || '含AI生成内容',
      immediate: false,
      scheduleAt: s.at.toISOString(),
    });
    patchTask(task.id, { seriesId, seriesIndex: i + 1 });
    taskIds.push(task.id);
    titles.push(copy.title);
  });

  const series: PubSeries = {
    id: seriesId, accountId: input.accountId, createdAt: now,
    startDate: input.startDate, startTime: input.startTime,
    dailyCount, intervalMin, titles, taskIds,
  };
  listSeries().push(series);
  save();
  return series;
}
