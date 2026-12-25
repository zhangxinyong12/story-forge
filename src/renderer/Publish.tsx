// 自动发布：视频号多账号绑定（每号独立浏览器会话）+ 发布计划队列（可调整）
import { useCallback, useEffect, useState } from 'react';
import type { ProjectInfo, PubEvent, PubSeriesInput, PubStatus, PubTask, PubTaskInput, WxAccount } from '../shared/types';

interface Props {
  preselect: ProjectInfo | null;      // 作品库详情「加入发布计划」跳入
  onConsumePreselect: () => void;
}

const STATUS_META: Record<PubStatus, { label: string; cls: string }> = {
  pending: { label: '待发布', cls: 'border-line bg-panel text-dim' },
  publishing: { label: '发布中', cls: 'border-brand/40 bg-brand/10 text-brand-deep animate-pulse' },
  done: { label: '已发布', cls: 'border-ok/40 bg-[#e9f8ef] text-ok' },
  failed: { label: '失败', cls: 'border-err/40 bg-[#fdf0f0] text-err' },
  cancelled: { label: '已取消', cls: 'border-line bg-panel text-dim line-through' },
  missed: { label: '已过期', cls: 'border-err/30 bg-panel text-dim' },
};

const AI_LABELS = ['含AI生成内容', '无需标注', '虚构剧情', '营销广告', '自行拍摄', '转载'];

const pad = (n: number): string => String(n).padStart(2, '0');

/** 默认定时：明天 20:00（中老年黄金时段） */
function defaultSchedule(): string {
  const d = new Date(Date.now() + 24 * 3600_000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T20:00`;
}

function fmt(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function Publish({ preselect, onConsumePreselect }: Props) {
  const [accounts, setAccounts] = useState<WxAccount[]>([]);
  const [tasks, setTasks] = useState<PubTask[]>([]);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [pubMsgs, setPubMsgs] = useState<Record<string, string>>({});
  const [binding, setBinding] = useState(false);
  const [bindMsg, setBindMsg] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState({ title: '', description: '', schedule: '' });
  const [toast, setToast] = useState('');

  // 新建表单（单条 / 批量系列 双模式）
  const [kind, setKind] = useState<'single' | 'batch'>('single');
  const [accId, setAccId] = useState('');
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [aiLabel, setAiLabel] = useState(AI_LABELS[0]);
  const [mode, setMode] = useState<'now' | 'schedule'>('schedule');
  const [schedule, setSchedule] = useState(defaultSchedule);
  const [formErr, setFormErr] = useState('');
  // 批量系列
  const [selected, setSelected] = useState<ProjectInfo[]>([]);
  const [batchDate, setBatchDate] = useState(defaultSchedule().slice(0, 10));
  const [batchTime, setBatchTime] = useState('20:00');
  const [dailyCount, setDailyCount] = useState(1);
  const [intervalMin, setIntervalMin] = useState(180);

  const toast_ = useCallback((m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(''), 2200);
  }, []);

  const refreshAccounts = useCallback(async () => setAccounts(await window.forge.pubListAccounts()), []);
  const refreshTasks = useCallback(async () => setTasks(await window.forge.pubListTasks()), []);

  useEffect(() => {
    void refreshAccounts();
    void refreshTasks();
    void window.forge.listProjects().then(ps => setProjects(ps.filter(p => p.hasFinal)));
    // 发布事件：更新行内进度消息；终态回读全量 + 账号态（登录失效会标 unbound）
    return window.forge.onPubEvent((e: PubEvent) => {
      if (e.taskId && e.message) setPubMsgs(prev => ({ ...prev, [e.taskId!]: e.message! }));
      if (e.status && ['done', 'failed', 'missed', 'cancelled', 'pending'].includes(e.status)) {
        void refreshTasks();
        if (['done', 'failed', 'missed'].includes(e.status)) void refreshAccounts();
      }
    });
  }, [refreshAccounts, refreshTasks]);

  // 作品库详情「加入发布计划」跳入：预选作品并预填视频号文案
  useEffect(() => {
    if (!preselect) return;
    setProject(preselect);
    void (async () => {
      try {
        const kits = await window.forge.getPublishKits(preselect.dir);
        const sph = kits['sph'];
        const body = sph?.texts[0] ?? '';
        setDescription(body || preselect.topic);
        setTitle(body ? [...body.split(/[。！？\n]/)[0]].slice(0, 16).join('').replace(/[，,]/g, ' ') : [...preselect.topic].slice(0, 16).join(''));
      } catch {
        setDescription(preselect.topic);
      }
    })();
    onConsumePreselect();
  }, [preselect, onConsumePreselect]);

  // 手动选作品时同样预填
  const pickProject = useCallback(async (dir: string) => {
    const p = projects.find(x => x.dir === dir) ?? null;
    setProject(p);
    if (!p) { setDescription(''); setTitle(''); return; }
    try {
      const kits = await window.forge.getPublishKits(p.dir);
      const sph = kits['sph'];
      const body = sph?.texts[0] ?? '';
      setDescription(body || p.topic);
      setTitle(body ? [...body.split(/[。！？\n]/)[0]].slice(0, 16).join('').replace(/[，,]/g, ' ') : [...p.topic].slice(0, 16).join(''));
    } catch {
      setDescription(p.topic);
      setTitle([...p.topic].slice(0, 16).join(''));
    }
  }, [projects]);

  const bind = useCallback(async () => {
    setBinding(true);
    setBindMsg('');
    try {
      const r = await window.forge.pubAddAccount();
      if (r.ok && r.account) {
        await refreshAccounts();
        if (!accId) setAccId(r.account.id);
        setBindMsg(`已绑定「${r.account.name}」`);
      } else {
        setBindMsg(r.message ?? '绑定未完成');
      }
    } catch (e) {
      setBindMsg((e as Error).message);
    } finally {
      setBinding(false);
    }
  }, [accId, refreshAccounts]);

  const checkAcc = useCallback(async (id: string) => {
    setCheckingId(id);
    try {
      const acc = await window.forge.pubCheckAccount(id);
      setAccounts(prev => prev.map(a => (a.id === acc.id ? acc : a)));
      toast_(acc.status === 'bound' ? '登录态正常' : '登录态已失效，建议重新绑定新账号');
    } finally {
      setCheckingId(null);
    }
  }, [toast_]);

  const removeAcc = useCallback(async (a: WxAccount) => {
    if (!window.confirm(`删除「${a.name}」？将同时清除其登录数据与全部发布任务，不可恢复。`)) return;
    await window.forge.pubRemoveAccount(a.id);
    if (accId === a.id) setAccId('');
    await Promise.all([refreshAccounts(), refreshTasks()]);
  }, [accId, refreshAccounts, refreshTasks]);

  const saveName = useCallback(async (id: string) => {
    await window.forge.pubRenameAccount(id, nameDraft);
    setRenaming(null);
    await refreshAccounts();
  }, [nameDraft, refreshAccounts]);

  const create = useCallback(async () => {
    setFormErr('');
    if (!accounts.some(a => a.id === accId && a.status === 'bound')) { setFormErr('请选择一个登录态正常的账号'); return; }
    if (!project) { setFormErr('请选择要发布的作品'); return; }
    if (!description.trim()) { setFormErr('请填写标题和描述'); return; }
    const input: PubTaskInput = {
      accountId: accId, projectDir: project.dir, videoPath: project.finalPath,
      coverPath: project.coverPath || undefined,
      title, description, aiLabel, immediate: mode === 'now', scheduleAt: '',
    };
    if (mode === 'schedule') {
      const t = Date.parse(schedule);
      if (!Number.isFinite(t) || t <= Date.now()) { setFormErr('定时时间必须晚于现在'); return; }
      if (t - Date.now() > 13.5 * 24 * 3600_000) { setFormErr('定时发布最长支持约 14 天内'); return; }
      input.scheduleAt = new Date(t).toISOString();
    }
    try {
      await window.forge.pubCreateTask(input);
      await refreshTasks();
      toast_(mode === 'now' ? '已开始发布，进度见下方队列' : '已加入发布计划');
    } catch (e) {
      setFormErr((e as Error).message);
    }
  }, [accounts, accId, project, title, description, aiLabel, mode, schedule, refreshTasks, toast_]);

  // —— 批量系列：槽位预览与提交（语义与主进程 series.ts 一致）——
  const toggleSelected = useCallback((p: ProjectInfo) => {
    setSelected(prev => prev.some(x => x.dir === p.dir) ? prev.filter(x => x.dir !== p.dir) : [...prev, p]);
  }, []);

  const batchPreview = useCallback((): { slots: string[]; total: number } => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(batchDate);
    const tm = /^(\d{1,2}):(\d{2})$/.exec(batchTime);
    if (!m || !tm || selected.length === 0) return { slots: [], total: 0 };
    const base = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(tm[1]), Number(tm[2]), 0, 0);
    if (Number.isNaN(base.getTime())) return { slots: [], total: 0 };
    const minTime = Date.now() + 2 * 60_000;
    const out: string[] = [];
    let day = new Date(base);
    let made = 0;
    let guard = 0;
    while (made < selected.length && guard++ < 400) {
      for (let k = 0; k < dailyCount && made < selected.length; k++) {
        const at = new Date(day);
        at.setMinutes(day.getMinutes() + k * intervalMin);
        if (at.getTime() < minTime) continue;
        made++;
        if (out.length < 4) {
          out.push(`${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`);
        }
      }
      day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, base.getHours(), base.getMinutes(), 0, 0);
    }
    return { slots: out, total: made };
  }, [batchDate, batchTime, dailyCount, intervalMin, selected.length]);

  const createSeries = useCallback(async () => {
    setFormErr('');
    if (!accounts.some(a => a.id === accId && a.status === 'bound')) { setFormErr('请选择一个登录态正常的账号'); return; }
    if (selected.length === 0) { setFormErr('请选择至少 1 个作品'); return; }
    const input: PubSeriesInput = {
      accountId: accId, aiLabel, startDate: batchDate, startTime: batchTime,
      dailyCount, intervalMin,
      items: selected.map(p => ({ projectDir: p.dir, videoPath: p.finalPath, coverPath: p.coverPath || undefined })),
    };
    try {
      const s = await window.forge.pubCreateSeries(input);
      await refreshTasks();
      toast_(`系列已生成：${s.taskIds.length} 条任务入队`);
      setSelected([]);
    } catch (e) {
      setFormErr((e as Error).message);
    }
  }, [accounts, accId, selected, aiLabel, batchDate, batchTime, dailyCount, intervalMin, refreshTasks, toast_]);

  const startEdit = useCallback((t: PubTask) => {
    setEditId(t.id);
    setEdit({
      title: t.title, description: t.description,
      schedule: (() => {
        const d = new Date(t.scheduleAt);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
      })(),
    });
  }, []);

  const saveEdit = useCallback(async (t: PubTask) => {
    try {
      const patch: Record<string, string> = { title: edit.title, description: edit.description };
      if (edit.schedule) {
        const d = Date.parse(edit.schedule);
        if (!Number.isFinite(d) || d <= Date.now()) { toast_('定时时间必须晚于现在'); return; }
        patch.scheduleAt = new Date(d).toISOString();
      }
      await window.forge.pubUpdateTask(t.id, patch);
      setEditId(null);
      await refreshTasks();
      toast_('已保存调整');
    } catch (e) {
      toast_((e as Error).message);
    }
  }, [edit, refreshTasks, toast_]);

  const act = useCallback(async (fn: () => Promise<unknown>, okMsg: string) => {
    try {
      await fn();
      await refreshTasks();
      toast_(okMsg);
    } catch (e) {
      toast_((e as Error).message);
    }
  }, [refreshTasks, toast_]);

  const accName = (id: string): string => accounts.find(a => a.id === id)?.name ?? '未知账号';
  const sorted = [...tasks].sort((a, b) => {
    const pa = a.status === 'pending' || a.status === 'publishing' ? 0 : 1;
    const pb = b.status === 'pending' || b.status === 'publishing' ? 0 : 1;
    return pa !== pb ? pa - pb : a.scheduleAt.localeCompare(b.scheduleAt);
  });

  return (
    <div className="flex flex-col gap-4">

      {/* 账号栏 */}
      <section className="card">
        <h2 className="mb-3 flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          📶 视频号账号
          <small className="text-xs font-normal text-dim">每个号一个独立浏览器会话，互不串号；登录一次长期有效</small>
          <span className="flex-1" />
          <button className="btn btn-primary" disabled={binding} onClick={() => void bind()}>
            {binding ? '等待扫码…' : '＋ 绑定账号'}
          </button>
        </h2>
        {binding && (
          <div className="mb-3 rounded-lg border border-brand/30 bg-brand/5 px-4 py-2.5 text-[13px] text-brand-deep">
            已打开登录窗口：请用需要绑定的微信号扫码登录视频号助手，登录成功后窗口会自动关闭并完成绑定。
          </div>
        )}
        {bindMsg && !binding && <p className="mb-2.5 text-xs text-dim">{bindMsg}</p>}
        {accounts.length === 0 && !binding && (
          <p className="hint">还没有绑定账号。点「＋ 绑定账号」用微信扫码登录即可（支持多个号，一个号一个隔离会话）。</p>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2.5">
          {accounts.map(a => (
            <div key={a.id} className="rounded-xl border border-line bg-panel p-3">
              {renaming === a.id ? (
                <div className="flex items-center gap-1.5">
                  <input className="field py-1.5 text-[13px]" value={nameDraft} autoFocus
                    onChange={e => setNameDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') void saveName(a.id); }} />
                  <button className="btn px-2 py-1 text-[11px]" onClick={() => void saveName(a.id)}>存</button>
                  <button className="btn px-2 py-1 text-[11px]" onClick={() => setRenaming(null)}>取消</button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${
                    a.status === 'bound' ? 'bg-ok' : a.status === 'checking' ? 'animate-pulse bg-brand' : 'bg-err'
                  }`} />
                  <b className="min-w-0 flex-1 truncate text-[13.5px]">{a.name}</b>
                  <button className="text-[11px] text-dim hover:text-brand"
                    onClick={() => { setRenaming(a.id); setNameDraft(a.name); }}>改名</button>
                </div>
              )}
              <div className="mt-1 text-[11px] leading-relaxed text-dim">
                {a.status === 'bound' && `登录态正常 · 绑定于 ${a.boundAt.slice(0, 10)}`}
                {a.status === 'checking' && '检测登录态中…'}
                {a.status === 'unbound' && '登录态失效（微信端退出或过期）'}
                <br />独立会话：{a.partition}
              </div>
              <div className="mt-2 flex gap-1.5">
                <button className="btn px-2 py-1 text-[11px]" disabled={checkingId !== null}
                  onClick={() => void checkAcc(a.id)}>
                  {checkingId === a.id ? '检测中…' : '重新检测'}
                </button>
                <button className="btn px-2 py-1 text-[11px] hover:border-err hover:text-err"
                  onClick={() => void removeAcc(a)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 新建发布计划：单条 / 批量系列 */}
      <section className="card">
        <h2 className="mb-3 flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          🗓 新建发布计划
          <span className="flex-1" />
          <span className="flex rounded-lg border border-line p-0.5">
            <button className={`rounded-md px-3 py-1 text-[12px] ${kind === 'single' ? 'bg-brand font-semibold text-white' : 'text-dim hover:text-ink'}`}
              onClick={() => { setKind('single'); setFormErr(''); }}>单条</button>
            <button className={`rounded-md px-3 py-1 text-[12px] ${kind === 'batch' ? 'bg-brand font-semibold text-white' : 'text-dim hover:text-ink'}`}
              onClick={() => { setKind('batch'); setFormErr(''); }}>批量系列</button>
          </span>
        </h2>

        <div className="grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-1.5 text-xs text-dim">发布账号
            <select className="field" value={accId} onChange={e => setAccId(e.target.value)}>
              <option value="">选择账号…</option>
              {accounts.map(a => (
                <option key={a.id} value={a.id} disabled={a.status !== 'bound'}>
                  {a.name}{a.status !== 'bound' ? '（登录失效）' : ''}
                </option>
              ))}
            </select>
          </label>
          {kind === 'single' ? (
            <label className="flex flex-col gap-1.5 text-xs text-dim">作品（仅成片完成）
              <select className="field" value={project?.dir ?? ''} onChange={e => void pickProject(e.target.value)}>
                <option value="">选择作品…</option>
                {projects.map(p => <option key={p.dir} value={p.dir}>{p.topic}（{p.duration}s）</option>)}
              </select>
            </label>
          ) : (
            <label className="flex flex-col gap-1.5 text-xs text-dim">内容标注
              <select className="field" value={aiLabel} onChange={e => setAiLabel(e.target.value)}>
                {AI_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
              </select>
            </label>
          )}
        </div>

        {kind === 'single' ? (
          <>
            <label className="mt-3 flex flex-col gap-1.5 text-xs text-dim">短标题（≤16 字，中文逗号会自动转空格）
              <input className="field" value={title} maxLength={16}
                placeholder="例：落榜不可怕 心垮了才可怕"
                onChange={e => setTitle(e.target.value)} />
            </label>
            <label className="mt-3 flex flex-col gap-1.5 text-xs text-dim">标题和描述（# 话题自动识别；可到作品详情生成「视频号文案」后自动带出）
              <textarea className="field resize-y" rows={3} value={description}
                placeholder="40~80 字，克制不标题党，结尾放 2~3 个 # 话题"
                onChange={e => setDescription(e.target.value)} />
            </label>
            {project && (
              <p className="mt-2 text-[11.5px] leading-relaxed text-dim">
                封面：{project.coverPath
                  ? '✅ 自定义封面（作品详情「封面工坊」生成，发布时自动上传）'
                  : '默认截帧 —— 建议先到作品详情「🖼 封面工坊」生成大字标题封面，完播与点击都更好'}
              </p>
            )}
            <div className="mt-3 grid grid-cols-3 gap-4">
              <label className="flex flex-col gap-1.5 text-xs text-dim">内容标注
                <select className="field" value={aiLabel} onChange={e => setAiLabel(e.target.value)}>
                  {AI_LABELS.map(l => <option key={l} value={l}>{l}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-xs text-dim">发布方式
                <select className="field" value={mode} onChange={e => setMode(e.target.value as 'now' | 'schedule')}>
                  <option value="schedule">定时发布</option>
                  <option value="now">立即发布</option>
                </select>
              </label>
              <label className={`flex flex-col gap-1.5 text-xs text-dim ${mode === 'now' ? 'opacity-40' : ''}`}>定时时刻
                <input type="datetime-local" className="field" value={schedule} disabled={mode === 'now'}
                  onChange={e => setSchedule(e.target.value)} />
              </label>
            </div>
            {formErr && <p className="mt-2.5 text-xs text-err">❌ {formErr}</p>}
            <div className="mt-3.5 flex items-center gap-3">
              <button className="btn btn-primary" onClick={() => void create()}>
                {mode === 'now' ? '🚀 立即发布' : '🗓 加入发布计划'}
              </button>
              <p className="hint">定时发布需保持本软件开启；到点前错开软件会标「已过期」可重排</p>
            </div>
          </>
        ) : (
          <>
            <div className="mt-3">
              <div className="mb-1.5 flex items-center gap-2 text-xs text-dim">
                作品（点击加入队列，顺序即发布顺序；已选 {selected.length} 个）
                {selected.length > 0 && (
                  <button className="hover:text-err" onClick={() => setSelected([])}>清空</button>
                )}
              </div>
              <div className="max-h-44 overflow-y-auto rounded-lg border border-line bg-panel p-2">
                <div className="grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-1.5">
                  {projects.map(p => {
                    const idx = selected.findIndex(x => x.dir === p.dir);
                    return (
                      <button key={p.dir}
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-[12px] transition-colors ${
                          idx >= 0 ? 'border-brand bg-brand/5 text-brand-deep' : 'border-line bg-white text-ink/80 hover:border-brand'
                        }`}
                        onClick={() => toggleSelected(p)}>
                        {idx >= 0 && (
                          <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand text-[10px] font-bold text-white">
                            {idx + 1}
                          </span>
                        )}
                        <span className="min-w-0 flex-1 truncate">{p.topic}</span>
                        <span className="shrink-0 text-[10px] text-dim">{p.duration}s</span>
                      </button>
                    );
                  })}
                  {projects.length === 0 && <p className="hint px-1 py-2">作品库还没有成片，先去「新建项目」生成。</p>}
                </div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-4 gap-4">
              <label className="flex flex-col gap-1.5 text-xs text-dim">开始日期
                <input type="date" className="field" value={batchDate} onChange={e => setBatchDate(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1.5 text-xs text-dim">首条时刻
                <input type="time" className="field" value={batchTime} onChange={e => setBatchTime(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1.5 text-xs text-dim">每天条数（1~10）
                <input type="number" className="field" min={1} max={10} value={dailyCount}
                  onChange={e => setDailyCount(Math.max(1, Math.min(10, Math.round(Number(e.target.value) || 1))))} />
              </label>
              <label className="flex flex-col gap-1.5 text-xs text-dim">间隔（分钟，10~720）
                <input type="number" className="field" min={10} max={720} step={10} value={intervalMin}
                  onChange={e => setIntervalMin(Math.max(10, Math.min(720, Math.round(Number(e.target.value) || 10))))} />
              </label>
            </div>
            {(() => {
              const pv = batchPreview();
              return pv.slots.length > 0 ? (
                <p className="mt-2.5 rounded-lg bg-panel px-3 py-2 text-[12px] leading-relaxed text-dim">
                  预览：共 <b className="text-ink">{pv.total}</b> 条 · 每天 {dailyCount} 条 · 间隔 {intervalMin} 分钟 ·
                  开头时点：{pv.slots.join(' → ')}{pv.total > 4 ? ' …' : ''}
                  <br />每条文案自动取该作品的「视频号文案包」（没生成则用主题兜底）；封面自动带作品的自定义封面（没有则默认截帧），生成后可逐条编辑。
                </p>
              ) : null;
            })()}
            {formErr && <p className="mt-2.5 text-xs text-err">❌ {formErr}</p>}
            <div className="mt-3.5 flex items-center gap-3">
              <button className="btn btn-primary" onClick={() => void createSeries()}>🗓 生成发布系列</button>
              <p className="hint">到点前 15 分钟自动启动发布；临近时刻由微信「定时发表」兜底，超过 14 天的槽位到点直接发</p>
            </div>
          </>
        )}
      </section>

      {/* 发布队列 */}
      <section className="card">
        <h2 className="mb-3 text-[15px] font-semibold">
          📤 发布队列
          <small className="ml-1.5 text-xs font-normal text-dim">
            共 {tasks.length} 条 · 待发布 {tasks.filter(t => t.status === 'pending').length} · 跨账号并行、单账号串行
          </small>
        </h2>
        {sorted.length === 0 && <p className="hint">队列为空。在上方创建第一条发布计划吧。</p>}
        <div className="flex flex-col gap-2">
          {sorted.map(t => {
            const meta = STATUS_META[t.status];
            const live = pubMsgs[t.id];
            const proj = projects.find(p => p.dir === t.projectDir);
            return (
              <div key={t.id} className="rounded-xl border border-line bg-panel px-3.5 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.cls}`}>{meta.label}</span>
                  {t.seriesId && (
                    <span className="shrink-0 rounded bg-brand/10 px-1.5 py-0.5 text-[10px] font-semibold text-brand-deep">
                      系列 #{t.seriesIndex}
                    </span>
                  )}
                  <b className="min-w-0 flex-1 truncate text-[13.5px]">{t.title || proj?.topic || '（作品已删除）'}</b>
                  <span className="text-[11px] text-dim">@{accName(t.accountId)}</span>
                  <span className="text-[11px] tabular-nums text-dim">{t.immediate && t.status === 'done' ? '立即' : fmt(t.scheduleAt)}</span>
                  <span className="flex gap-1.5">
                    {t.status === 'pending' && (
                      <>
                        <button className="btn px-2 py-1 text-[11px]" onClick={() => void act(() => window.forge.pubRunNow(t.id), '已发起立即发布')}>⚡ 立即</button>
                        <button className="btn px-2 py-1 text-[11px]" onClick={() => startEdit(t)}>编辑</button>
                        <button className="btn px-2 py-1 text-[11px] hover:border-err hover:text-err" onClick={() => void act(() => window.forge.pubCancelTask(t.id), '已取消')}>取消</button>
                      </>
                    )}
                    {(t.status === 'failed' || t.status === 'missed' || t.status === 'cancelled') && (
                      <>
                        <button className="btn px-2 py-1 text-[11px]" onClick={() => void act(() => window.forge.pubRetryTask(t.id), '已重新发起发布')}>🔄 重试</button>
                        {t.status === 'failed' && (
                          <button className="btn px-2 py-1 text-[11px]" onClick={() => void act(async () => {
                            const dir = await window.forge.pubTaskLogsDir(t.id);
                            window.forge.reveal(dir);
                          }, '已打开日志目录')}>📁 日志</button>
                        )}
                      </>
                    )}
                  </span>
                </div>
                {(t.status === 'publishing' || t.status === 'failed' || t.status === 'missed' || t.status === 'done') && (
                  <p className={`mt-1.5 text-[12px] leading-relaxed ${
                    t.status === 'failed' ? 'text-err' : t.status === 'done' ? 'text-ok' : 'text-dim'
                  }`}>
                    {t.status === 'failed' && (t.error ?? '失败')}
                    {t.status === 'done' && (t.resultNote ?? '发布成功')}
                    {t.status === 'missed' && (t.error ?? '已错过预定时间')}
                    {t.status === 'publishing' && (live ?? '正在打开视频号助手…')}
                  </p>
                )}
                {editId === t.id && (
                  <div className="mt-2.5 rounded-lg border border-line bg-white p-3">
                    <input className="field mb-2" value={edit.title} maxLength={16}
                      onChange={e => setEdit(s => ({ ...s, title: e.target.value }))} />
                    <textarea className="field mb-2 resize-y" rows={3} value={edit.description}
                      onChange={e => setEdit(s => ({ ...s, description: e.target.value }))} />
                    <div className="flex items-center gap-2">
                      <input type="datetime-local" className="field" value={edit.schedule}
                        onChange={e => setEdit(s => ({ ...s, schedule: e.target.value }))} />
                      <button className="btn btn-primary shrink-0" onClick={() => void saveEdit(t)}>保存调整</button>
                      <button className="btn shrink-0" onClick={() => setEditId(null)}>收起</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {toast && <div className="fixed right-4 top-3.5 z-50 rounded-lg bg-ink px-4 py-2 text-[12.5px] text-white">{toast}</div>}
    </div>
  );
}
