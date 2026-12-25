// 定时调度：30 秒扫描到期任务 → 执行；同账号串行（执行中跳过）、跨账号并行。
// 应用没开着而错过的任务标 missed，由用户重排。
import type { PubEvent, PubTask } from '../../shared/types';
import { setAccountStatus } from './accounts';
import { listTasks, setStatus } from './plans';
import { runTask } from './runner';

type Emit = (e: PubEvent) => void;

const MISSED_MS = 60 * 60_000;   // 超过 1 小时视为错过
/** 定时任务提前量：微信「定时发表」要求目标时刻仍在未来，须在到点前启动自动化 */
const LEAD_MS = 15 * 60_000;

let timer: ReturnType<typeof setInterval> | null = null;
const busy = new Set<string>();  // 正在发布的 accountId

export function isAccountBusy(accountId: string): boolean {
  return busy.has(accountId);
}

export function startScheduler(emit: Emit): void {
  if (timer) return;
  timer = setInterval(() => void tick(emit), 30_000);
  void tick(emit);   // 启动即扫一遍：应用关闭期间错过的任务在这里标 missed
}

export function stopScheduler(): void {
  if (timer) { clearInterval(timer); timer = null; }
}

async function tick(emit: Emit): Promise<void> {
  const now = Date.now();
  for (const t of listTasks()) {
    if (t.status !== 'pending' || busy.has(t.accountId)) continue;
    const due = Date.parse(t.scheduleAt);
    if (!Number.isFinite(due)) continue;
    if (now - due > MISSED_MS) {
      setStatus(t.id, 'missed', { error: '到点时软件未在运行，已标记过期；可编辑重排时间或点重试立即发布' });
      emit({ taskId: t.id, accountId: t.accountId, status: 'missed', message: '已错过预定发布时间' });
      continue;
    }
    // 定时任务提前 LEAD 启动（留出上传+填文案时间，微信定时面板拿到的目标时刻仍在未来）
    const fireAt = t.immediate ? due : due - LEAD_MS;
    if (now < fireAt) continue;
    void execute(t, emit);
  }
}

/** 立即执行一条任务（pub-run-now / pub-retry-task / 建任务即发 共用）；忙时抛错 */
export async function executeNow(task: PubTask, emit: Emit): Promise<void> {
  if (busy.has(task.accountId)) throw new Error('该账号有任务正在发布，本任务保持待发布，稍后自动执行');
  await execute(task, emit);
}

async function execute(t: PubTask, emit: Emit): Promise<void> {
  busy.add(t.accountId);
  setStatus(t.id, 'publishing', { startedAt: new Date().toISOString(), error: undefined, resultNote: undefined });
  emit({ taskId: t.id, accountId: t.accountId, status: 'publishing', message: '开始发布' });
  const r = await runTask(t, emit);
  if (r.ok) {
    setStatus(t.id, 'done', { finishedAt: new Date().toISOString(), resultNote: r.note ?? '发布成功', error: undefined });
  } else {
    setStatus(t.id, 'failed', { finishedAt: new Date().toISOString(), error: r.error ?? '未知错误' });
    if (r.unbound) setAccountStatus(t.accountId, 'unbound');
  }
  emit({
    taskId: t.id, accountId: t.accountId,
    status: r.ok ? 'done' : 'failed',
    message: r.ok ? (r.note ?? '发布成功') : (r.error ?? '发布失败'),
  });
  busy.delete(t.accountId);
}
