// 作品详情页：顶部信息条（小封面 → 弹窗播放）+ 封面工坊（多模板底图压字）+ 发布文案区
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CoverSpec, CoverSpecBundle, CoverTemplateDef, PlatformDef, ProjectInfo, PublishKit } from '../shared/types';

const fileUrl = (p: string): string =>
  'file:///' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');

/** 字符计数；X 平台按 Twitter 权重（中文/全角 = 2） */
function countLen(text: string, weighted: boolean): number {
  if (!weighted) return [...text].length;
  let n = 0;
  for (const ch of text) n += (ch.codePointAt(0) ?? 0) > 127 ? 2 : 1;
  return n;
}

interface Props {
  info: ProjectInfo;
  imageModelId: string;   // 封面底图生图模型（新建页当前选择）
  onBack: () => void;
  onChanged: () => void;   // 文案数/封面变化后刷新列表徽标与缩略图
  onPlanPublish?: (info: ProjectInfo) => void;   // 跳「自动发布」并预选本作品
}

export default function ProjectDetail({ info, imageModelId, onBack, onChanged, onPlanPublish }: Props) {
  const [platforms, setPlatforms] = useState<PlatformDef[]>([]);
  const [kits, setKits] = useState<Record<string, PublishKit>>({});
  const [cur, setCur] = useState(0);
  const [genId, setGenId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [playing, setPlaying] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const saveTimer = useRef<number | null>(null);

  // —— 封面工坊状态 ——
  const [coverTemplates, setCoverTemplates] = useState<CoverTemplateDef[]>([]);
  const [coverBundle, setCoverBundle] = useState<CoverSpecBundle | null>(null);
  const [coverSpec, setCoverSpec] = useState<CoverSpec>({ templateId: 'ink-gold', title: '', subtitle: '', bgMode: 'ai' });
  const [coverErr, setCoverErr] = useState('');
  const [coverTick, setCoverTick] = useState(0);           // 预览图 cache-bust
  const [coverBusy, setCoverBusy] = useState(false);
  const [coverSuggesting, setCoverSuggesting] = useState(false);
  const coverSaveTimer = useRef<number | null>(null);

  useEffect(() => {
    void window.forge.listPlatforms().then(setPlatforms);
    void window.forge.getPublishKits(info.dir).then(setKits);
    void window.forge.listCoverTemplates().then(setCoverTemplates);
    void window.forge.getCoverSpec(info.dir).then(b => {
      setCoverBundle(b);
      if (b.spec) setCoverSpec(b.spec);
    });
  }, [info.dir]);

  // Esc 关闭播放弹窗
  useEffect(() => {
    const fn = (e: KeyboardEvent): void => { if (e.key === 'Escape') setPlaying(false); };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 1800);
  }, []);

  const copy = useCallback((text: string, label: string) => {
    window.forge.copyText(text);
    showToast(`已复制${label}`);
  }, [showToast]);

  // —— 封面工坊：编辑配置（防抖落盘）/ AI 拟标题 / 生成 ——

  function editCover(patch: Partial<CoverSpec>): void {
    setCoverSpec(prev => {
      const next = { ...prev, ...patch };
      if (coverSaveTimer.current) clearTimeout(coverSaveTimer.current);
      coverSaveTimer.current = window.setTimeout(() => { void window.forge.saveCoverSpec(info.dir, next); }, 600);
      return next;
    });
  }

  async function suggestTitles(): Promise<void> {
    setCoverSuggesting(true); setCoverErr('');
    try {
      const s = await window.forge.suggestCoverTitles(info.dir);
      editCover({ title: s.title, subtitle: s.subtitle });
      showToast('已按稿件拟标题，可直接改');
    } catch (e) {
      setCoverErr((e as Error).message);
    } finally {
      setCoverSuggesting(false);
    }
  }

  async function genCover(): Promise<void> {
    if (!coverSpec.title.trim()) { showToast('请先填主标题，或点「AI 拟标题」'); return; }
    if (coverSpec.bgMode === 'shot' && !coverSpec.shotId) { showToast('请在分镜图中选一张底图'); return; }
    setCoverBusy(true); setCoverErr('');
    try {
      const r = await window.forge.generateCover(info.dir, coverSpec, imageModelId);
      setCoverBundle(b => ({ spec: coverSpec, shots: b?.shots ?? [], coverPath: r.coverPath }));
      setCoverTick(Date.now());
      onChanged();   // 封面墙与顶部缩略图立即换新
      showToast('封面已生成，加入发布计划时自动带上');
    } catch (e) {
      setCoverErr((e as Error).message);
    } finally {
      setCoverBusy(false);
    }
  }

  async function delProject(): Promise<void> {
    if (!window.confirm(`确定删除「${info.topic}」？\n成片与全部素材将一并删除，不可恢复。`)) return;
    try {
      const r = await window.forge.deleteProject(info.dir);
      showToast(r.message);
    } catch (e) {
      showToast(`删除失败：${(e as Error).message}`);
      return;
    }
    onBack();
  }

  async function generate(pid: string): Promise<void> {
    setGenId(pid); setErr('');
    try {
      const kit = await window.forge.generatePublishKit(info.dir, pid);
      setKits(k => ({ ...k, [pid]: kit }));
      onChanged();
      showToast(`${platforms.find(p => p.id === pid)?.name ?? ''} 文案已生成，可直接编辑`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setGenId(null);
    }
  }

  /** 编辑字段：更新内存 + 防抖落盘 */
  function editField(pid: string, idx: number, text: string): void {
    setKits(prev => {
      const old = prev[pid];
      if (!old) return prev;
      const kit: PublishKit = { ...old, texts: old.texts.map((t, i) => (i === idx ? text : t)) };
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => { void window.forge.savePublishKit(info.dir, kit); }, 800);
      return { ...prev, [pid]: kit };
    });
  }

  const p = platforms[cur];
  const kit = p ? kits[p.id] : undefined;
  const generating = p ? genId === p.id : false;
  const genCount = Object.keys(kits).length;

  const copyAll = (): void => {
    if (!p || !kit) return;
    const body = kit.texts.join('\n\n');
    const tags = p.tagsMax > 0 && kit.tags.length ? '\n\n' + kit.tags.map(t => '#' + t).join(' ') : '';
    copy(body + tags, `：${p.name} 全部文案（标题+正文${p.tagsMax > 0 ? '+标签' : ''}）`);
  };

  return (
    <div className="flex flex-col gap-3.5">

      <button className="self-start text-[13px] text-dim hover:text-brand" onClick={onBack}>← 返回作品库</button>

      {/* 信息条：小封面（点击弹窗播放）+ 元信息 + 操作 */}
      <div className="flex items-start gap-3.5">
        {info.hasFinal ? (
          <button className="group relative block w-[104px] shrink-0 overflow-hidden rounded-xl bg-black" style={{ aspectRatio: '9/16' }}
            onClick={() => setPlaying(true)} title="点击播放">
            {info.coverPath
              ? <img src={fileUrl(info.coverPath)} alt="" className="absolute inset-0 h-full w-full object-cover" />
              : <div className="absolute inset-0 bg-panel" />}
            <span className="absolute left-1.5 top-1.5 rounded-md bg-black/40 px-1.5 py-0.5 text-[9px] text-white/85">9:16 · 1080×1920</span>
            <span className="absolute inset-0 m-auto grid h-8 w-8 place-items-center rounded-full border border-white/50 bg-white/15 text-[11px] text-white transition-colors group-hover:border-brand group-hover:bg-brand/85">▶</span>
            <span className="absolute bottom-1 right-1.5 rounded-md bg-black/40 px-1.5 py-0.5 text-[9px] text-white/75">点击播放</span>
          </button>
        ) : (
          <div className="grid w-[104px] shrink-0 place-items-center rounded-xl bg-panel text-xs text-dim" style={{ aspectRatio: '9/16' }}>无成片</div>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="mb-1 truncate text-[15px] font-bold">{info.topic}</h2>
          <div className="mb-2 text-xs leading-relaxed text-dim">
            {info.templateId || '历史'} · {info.duration ? `${info.duration} 秒` : '未完成'} · 生成于 {info.createdAt.replace('T', ' ').slice(0, 16).replace(/-/g, '/')}
            <br />成片 + 配音 + SRT + 配图（素材目录可用于剪映精修）
          </div>
          <div className="flex flex-wrap gap-2">
            {info.hasFinal && (
              <button className="btn" onClick={() => window.forge.reveal(info.finalPath)}>📁 打开成片位置</button>
            )}
            {info.hasFinal && onPlanPublish && (
              <button className="btn btn-primary" onClick={() => onPlanPublish(info)}>📤 加入发布计划</button>
            )}
            <button className="btn" onClick={() => window.forge.reveal(info.dir)}>查看全部素材</button>
            <button className="btn btn-danger" onClick={() => void delProject()}>🗑 删除此作品</button>
          </div>
        </div>
      </div>

      {/* 封面工坊：大字断言标题压印（对标号公式），发布时自动带自定义封面 */}
      {(() => {
        const coverPreview = coverBundle?.coverPath || info.coverPath;
        return (
          <section className="card">
            <h2 className="mb-3 flex flex-wrap items-center gap-2 text-[15px] font-semibold">
              🖼 封面工坊
              <small className="text-xs font-normal text-dim">大字断言标题 · 自检标准：缩到拇指盖大小两行字仍可读</small>
            </h2>
            <div className="flex items-start gap-4">
              <div className="w-[120px] shrink-0">
                <div className="relative overflow-hidden rounded-lg bg-panel" style={{ aspectRatio: '9/16' }}>
                  {coverPreview
                    ? <img src={fileUrl(coverPreview) + `?t=${coverTick}`} alt="" className="absolute inset-0 h-full w-full object-cover" />
                    : <div className="grid h-full w-full place-items-center text-[10px] text-dim">还没有封面</div>}
                </div>
                <div className="mt-1 text-center text-[10px] leading-tight text-dim">
                  {coverBundle?.coverPath ? '自定义封面' : '默认（分镜首图）'}
                </div>
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {coverTemplates.map(t => (
                    <button key={t.id} title={t.desc}
                      className={`rounded-lg border px-3 py-1.5 text-[12.5px] transition-colors ${
                        coverSpec.templateId === t.id
                          ? 'border-brand bg-brand/5 font-semibold text-brand-deep'
                          : 'border-line bg-white text-dim hover:border-brand hover:text-brand'
                      }`}
                      onClick={() => editCover({ templateId: t.id })}>{t.name}</button>
                  ))}
                </div>

                <div className="flex items-center gap-3 text-xs text-dim">
                  <span>底图：</span>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={coverSpec.bgMode === 'ai'} onChange={() => editCover({ bgMode: 'ai' })} />
                    AI 生成（≈¥0.12）
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={coverSpec.bgMode === 'shot'} onChange={() => editCover({ bgMode: 'shot' })} />
                    用分镜图（免费）
                  </label>
                </div>
                {coverSpec.bgMode === 'shot' && (
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {(coverBundle?.shots ?? []).map(s => (
                      <button key={s.id}
                        className={`relative h-[72px] w-[40px] shrink-0 overflow-hidden rounded-md border-2 ${
                          coverSpec.shotId === s.id ? 'border-brand' : 'border-line hover:border-brand/60'
                        }`}
                        onClick={() => editCover({ shotId: s.id })} title={s.id}>
                        <img src={fileUrl(s.path)} alt="" className="absolute inset-0 h-full w-full object-cover" />
                        <span className="absolute bottom-0 left-0 right-0 bg-black/45 text-center text-[8.5px] text-white">{s.id}</span>
                      </button>
                    ))}
                    {!(coverBundle?.shots ?? []).length && (
                      <span className="text-[11px] text-dim">本项目没有分镜图，请改用 AI 底图</span>
                    )}
                  </div>
                )}

                <div>
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-xs font-semibold">主标题</span>
                    <span className={`text-[11px] tabular-nums ${[...coverSpec.title.replace(/\n/g, '')].length > 12 ? 'font-bold text-err' : 'text-dim'}`}>
                      {[...coverSpec.title.replace(/\n/g, '')].length} / 12 字
                    </span>
                    <span className="flex-1" />
                    <button className="rounded-md border border-line px-2 py-0.5 text-[11px] text-dim hover:border-brand hover:text-brand"
                      disabled={coverSuggesting} onClick={() => void suggestTitles()}>
                      {coverSuggesting ? '拟定中…' : '✨ AI 拟标题'}
                    </button>
                  </div>
                  <textarea className="field resize-y font-sans" rows={1} value={coverSpec.title} spellCheck={false}
                    placeholder="断言句，如：人这辈子有四样东西"
                    onChange={e => editCover({ title: e.target.value })} />
                </div>
                <div>
                  <div className="mb-1 flex items-center gap-2">
                    <span className="text-xs font-semibold">副题（落点）</span>
                    <span className={`text-[11px] tabular-nums ${[...coverSpec.subtitle].length > 16 ? 'font-bold text-err' : 'text-dim'}`}>
                      {[...coverSpec.subtitle].length} / 16 字
                    </span>
                  </div>
                  <textarea className="field resize-y font-sans" rows={1} value={coverSpec.subtitle} spellCheck={false}
                    placeholder="安慰或落点句，如：你攥得再紧也留不住"
                    onChange={e => editCover({ subtitle: e.target.value })} />
                </div>

                {coverErr && <div className="rounded-lg bg-[#fdf0f0] px-3 py-2 text-xs text-err">❌ {coverErr}</div>}

                <div className="flex items-center gap-2.5">
                  <button className="rounded-xl bg-brand px-5 py-2.5 text-[13.5px] font-semibold text-white hover:bg-brand-deep"
                    disabled={coverBusy} onClick={() => void genCover()}>
                    {coverBusy ? '生成中…' : '🖼 生成封面'}
                  </button>
                  <span className="text-[11px] text-dim">
                    {coverBusy ? 'AI 底图约 10~20 秒，压字即时完成' : '生成后自动保存为封面，发布时自动带上'}
                  </span>
                </div>
              </div>
            </div>
          </section>
        );
      })()}

      {/* 发布文案 */}
      <section className="card">
        <h2 className="mb-3 flex flex-wrap items-center gap-2 text-[15px] font-semibold">
          📋 发布文案
          <small className="text-xs font-normal text-dim">发布前按平台生成 · 可直接编辑后复制</small>
          <span className="flex-1" />
          {genCount > 0 && <span className="text-[11px] text-dim">已生成 {genCount} 个平台</span>}
        </h2>

        {platforms.length === 0 ? (
          <p className="hint">加载平台定义…</p>
        ) : (
          <>
            <div className="mb-3 flex flex-wrap gap-1.5">
              {platforms.map((pl, i) => {
                const done = !!kits[pl.id];
                return (
                  <button key={pl.id}
                    className={`relative rounded-lg border py-1.5 pl-[22px] pr-3 text-[12.5px] transition-colors ${
                      i === cur ? 'border-brand bg-brand/5 font-semibold text-brand-deep' : 'border-line bg-white text-dim hover:border-brand hover:text-brand'
                    }`}
                    onClick={() => setCur(i)}>
                    <span className={`absolute left-2.5 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full ${done ? 'bg-ok' : 'bg-line'}`} />
                    {pl.icon} {pl.name}{done ? ' ✓' : ''}
                  </button>
                );
              })}
            </div>

            {err && (
              <div className="mb-3 rounded-lg bg-[#fdf0f0] px-3 py-2 text-xs text-err">❌ {err}</div>
            )}

            {p && generating ? (
              <div className="flex flex-col items-center gap-3 py-14 text-[12.5px] text-dim">
                <span className="block h-6 w-6 animate-spin rounded-full border-[3px] border-brand/20 border-t-brand" />
                正在按 {p.name} 平台规范生成文案…
              </div>
            ) : p && !kit ? (
              <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-line bg-bg py-10 text-center">
                <div className="text-[28px]">{p.icon}</div>
                <div className="text-[13px] font-semibold">还没有生成 {p.name} 的发布文案</div>
                <div className="max-w-md px-4 text-[11.5px] leading-relaxed text-dim">{p.tip}</div>
                <button className="mt-1 rounded-xl bg-brand px-5 py-2.5 text-[13.5px] font-semibold text-white hover:bg-brand-deep"
                  onClick={() => void generate(p.id)}>✨ 生成 {p.name} 文案</button>
                <div className="px-4 text-[11px] text-dim">只生成当前平台 · 约 5~10 秒 · 消耗少量 LLM 额度</div>
              </div>
            ) : p && kit && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1 rounded-lg bg-panel px-2.5 py-1.5 text-[11.5px] leading-relaxed text-dim">{p.tip}</div>
                  <div className="flex shrink-0 flex-col items-stretch gap-1.5">
                    <button className="btn justify-center px-2.5 py-1 text-[11.5px]" disabled={genId !== null}
                      onClick={() => void generate(p.id)}>🔄 重新生成</button>
                    <button className="btn btn-primary justify-center" onClick={copyAll}>📋 复制本平台全部</button>
                  </div>
                </div>
                <div className="text-[11px] text-dim">生成于 {kit.genAt.replace('T', ' ').slice(0, 16).replace(/-/g, '/')}（编辑自动保存）</div>

                {p.fields.map((f, i) => {
                  const text = kit.texts[i] ?? '';
                  const n = countLen(text, p.weighted);
                  const over = n > f.limit;
                  return (
                    <div key={i}>
                      <div className="mb-1 flex items-center gap-2">
                        <span className="text-xs font-semibold">{f.label}</span>
                        <span className="flex-1" />
                        <span className={`whitespace-nowrap text-[11px] tabular-nums ${over ? 'font-bold text-err' : 'text-dim'}`}>
                          {n} / {f.limit}{p.weighted ? ' 字符' : ' 字'}{over ? `（超出 ${n - f.limit}）` : ''}
                        </span>
                        <button className="rounded-md border border-line px-2 py-0.5 text-[11px] text-dim hover:border-brand hover:text-brand"
                          onClick={() => copy(text, `：${p.name} · ${f.label}`)}>复制</button>
                      </div>
                      <textarea className="field resize-y font-sans" rows={i === 0 && p.fields.length > 1 ? 1 : 4}
                        value={text} spellCheck={false}
                        onChange={e => editField(p.id, i, e.target.value)} />
                    </div>
                  );
                })}

                {p.tagsMax > 0 && kit.tags.length > 0 && (
                  <div>
                    <div className="mb-1 flex items-center gap-2">
                      <span className="text-xs font-semibold">话题标签（{kit.tags.length} 个）</span>
                      <span className="flex-1" />
                      <button className="rounded-md border border-line px-2 py-0.5 text-[11px] text-dim hover:border-brand hover:text-brand"
                        onClick={() => copy(kit.tags.map(t => '#' + t).join(' '), `：${p.name} 全部标签`)}>复制全部标签</button>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {kit.tags.map(t => (
                        <button key={t} className="rounded-full bg-panel px-2.5 py-1 text-[11.5px] text-ink/80 hover:bg-brand/10 hover:text-brand"
                          onClick={() => copy('#' + t, '：#' + t)}>#{t}</button>
                      ))}
                    </div>
                  </div>
                )}

                {kit.alts.length > 0 && (
                  <div>
                    <div className="mb-1 text-xs font-semibold">备选标题（点击复制）</div>
                    <div className="flex flex-col gap-1">
                      {kit.alts.map((a, i) => (
                        <button key={i} className="rounded-lg bg-panel px-2.5 py-1.5 text-left text-xs leading-relaxed hover:border-brand hover:bg-white hover:text-brand"
                          onClick={() => copy(a, '备选标题')}>{a}</button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>

      {/* 弹窗播放 */}
      {playing && info.hasFinal && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/60" onClick={() => setPlaying(false)}>
          <div className="relative w-[min(340px,82vw)]" onClick={e => e.stopPropagation()}>
            <button className="absolute -right-3 -top-3 z-10 grid h-7 w-7 place-items-center rounded-full bg-ink text-sm text-white hover:bg-brand"
              onClick={() => setPlaying(false)} aria-label="关闭">✕</button>
            <video src={fileUrl(info.finalPath)} controls autoPlay className="block aspect-[9/16] w-full rounded-2xl bg-black shadow-2xl" />
            <div className="mt-2 text-center text-[11px] text-dim">点 ✕ 或遮罩处关闭</div>
          </div>
        </div>
      )}

      {toast && (
        <div className="fixed right-4 top-3.5 z-50 rounded-lg bg-ink px-4 py-2 text-[12.5px] text-white">{toast}</div>
      )}
    </div>
  );
}
