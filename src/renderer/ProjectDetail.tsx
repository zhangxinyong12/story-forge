// 作品详情页：顶部信息条（小封面 → 弹窗播放）+ 发布文案区（按平台按需生成/编辑/复制）
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PlatformDef, ProjectInfo, PublishKit } from '../shared/types';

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
  onBack: () => void;
  onChanged: () => void;   // 文案数变化后刷新列表徽标
}

export default function ProjectDetail({ info, onBack, onChanged }: Props) {
  const [platforms, setPlatforms] = useState<PlatformDef[]>([]);
  const [kits, setKits] = useState<Record<string, PublishKit>>({});
  const [cur, setCur] = useState(0);
  const [genId, setGenId] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [toast, setToast] = useState('');
  const [playing, setPlaying] = useState(false);
  const toastTimer = useRef<number | null>(null);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    void window.forge.listPlatforms().then(setPlatforms);
    void window.forge.getPublishKits(info.dir).then(setKits);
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
            <button className="btn" onClick={() => window.forge.reveal(info.dir)}>查看全部素材</button>
          </div>
        </div>
      </div>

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
