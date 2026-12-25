import { useCallback, useEffect, useState } from 'react';
import type { AuthState, ForgeAPI, GenerateConfig, ImageModelDef, ProgressEvent, ProjectInfo, ProjectResult, ReelbookAPI, Settings, TemplateDef, TopicCard, VoiceDef } from '../shared/types';
import Chat from './Chat';
import LoginGate from './LoginGate';
import ProjectDetail from './ProjectDetail';
import Publish from './Publish';

declare global {
  interface Window { forge: ForgeAPI; reelbook: ReelbookAPI }
}

const fileUrl = (p: string): string =>
  'file:///' + p.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');

type TestState = { ok: boolean; message: string } | null;

/** 按格式识别 Key 归属：方舟 Key 以 ark- 开头；语音 Key 为 28~64 位无分隔 token */
function detectKeyType(k: string): 'ark' | 'speech' | 'unknown' {
  const t = k.trim();
  if (!t) return 'unknown';
  if (t.startsWith('ark-')) return 'ark';
  if (!/[\s-]/.test(t) && /^[0-9a-zA-Z]+$/.test(t) && t.length >= 28 && t.length <= 64) return 'speech';
  return 'unknown';
}

const STAGE_ORDER: { id: string; label: string }[] = [
  { id: 'write', label: '① 写稿' },
  { id: 'tts', label: '② 配音' },
  { id: 'align', label: '③ 字幕对齐' },
  { id: 'storyboard', label: '④ 分镜' },
  { id: 'images', label: '⑤ 配图' },
  { id: 'cover', label: '⑥ 封面' },
  { id: 'render', label: '⑦ 渲染成片' },
];

const NAV: { id: 'chat' | 'project' | 'pub' | 'library' | 'settings'; label: string }[] = [
  { id: 'chat', label: '💬 AI 策划' },
  { id: 'project', label: '🎬 新建项目' },
  { id: 'pub', label: '📤 自动发布' },
  { id: 'library', label: '📚 作品库' },
  { id: 'settings', label: '⚙️ 设置' },
];

function App() {
  // —— 授权门状态：null=启动中（等待 auth:status 恢复会话），未授权→登录页 ——
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [tab, setTab] = useState<'chat' | 'project' | 'pub' | 'library' | 'settings'>('chat');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [templates, setTemplates] = useState<TemplateDef[]>([]);
  const [voices, setVoices] = useState<VoiceDef[]>([]);
  const [models, setModels] = useState<ImageModelDef[]>([]);
  const [cfg, setCfg] = useState<GenerateConfig>({
    templateId: 'history', topic: '', voiceId: '', imageModelId: '', brief: '', coverTemplateId: 'ink-gold',
  });
  const [briefNotice, setBriefNotice] = useState('');
  const [pubPreselect, setPubPreselect] = useState<ProjectInfo | null>(null);
  const [stages, setStages] = useState<Record<string, { status: string; message: string; pct?: number }>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [script, setScript] = useState<string>('');
  const [result, setResult] = useState<ProjectResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string>('');
  const [arkTest, setArkTest] = useState<TestState>(null);
  const [speechTest, setSpeechTest] = useState<TestState>(null);
  const [testing, setTesting] = useState<'ark' | 'speech' | null>(null);
  const [topics, setTopics] = useState<{ title: string; angle: string; why: string }[]>([]);
  const [topicHint, setTopicHint] = useState('');
  const [thinkingTopics, setThinkingTopics] = useState(false);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [detail, setDetail] = useState<ProjectInfo | null>(null);
  const [logRef, setLogRef] = useState<HTMLDivElement | null>(null);

  const refreshProjects = useCallback(async () => {
    setProjects(await window.forge.listProjects());
  }, []);

  // 启动恢复会话：auth:status 首次调用会读本地卡密并向服务器复验，带回失效原因
  useEffect(() => {
    void window.reelbook.getAuthStatus()
      .then(setAuth)
      .catch((e) => setAuth({ authenticated: false, cdkMasked: '', expiresAt: null, deviceCode: '', message: (e as Error).message || '授权状态读取失败' }));
  }, []);

  // 授权后：每小时心跳一次（兜服务器侧禁用/作废/顶号；到期踢出不靠它，见下方本地倒计时）
  useEffect(() => {
    if (!auth?.authenticated || auth.bypass) return;
    const timer = window.setInterval(() => {
      void window.reelbook.heartbeat().then((next) => {
        setAuth((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      });
    }, 60 * 60_000);
    return () => window.clearInterval(timer);
  }, [auth?.authenticated, auth?.bypass]);

  // 会员到期本地到点即踢：按服务器下发的 expiresAt 秒级倒计时，到点立即踢回登录页（不依赖网络）
  useEffect(() => {
    if (!auth?.authenticated || auth.bypass || auth.expiresAt === null) return;
    const expiryMs = Date.parse(auth.expiresAt);
    if (!Number.isFinite(expiryMs)) return;
    const timer = window.setInterval(() => {
      if (Date.now() < expiryMs) return;
      void window.reelbook.expireSession().then(setAuth);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [auth?.authenticated, auth?.bypass, auth?.expiresAt]);

  const doLogout = useCallback(async () => {
    setAuth(await window.reelbook.logout());
  }, []);

  useEffect(() => {
    void window.forge.getSettings().then(s => setSettings(s));
    void window.forge.listTemplates().then(t => {
      setTemplates(t);
      setCfg(c => ({ ...c, templateId: t[0]?.id ?? 'history' }));
    });
    void window.forge.listVoices().then(v => {
      setVoices(v);
      setCfg(c => ({ ...c, voiceId: v[0]?.id ?? '' }));
    });
    void window.forge.listImageModels().then(m => {
      setModels(m);
      setCfg(c => ({ ...c, imageModelId: m[0]?.id ?? '' }));
    });
    return window.forge.onProgress((e: ProgressEvent) => {
      setStages(prev => ({ ...prev, [e.stage]: { status: e.status, message: e.message, pct: e.pct } }));
      setLogs(prev => [...prev.slice(-200), `[${e.stage}] ${e.message}`]);
      if (e.script) setScript(e.script);
      if (logRef) logRef.scrollTop = logRef.scrollHeight;
    });
  }, [logRef]);

  useEffect(() => {
    if (tab === 'library') void refreshProjects();
  }, [tab, refreshProjects]);

  const save = useCallback(async () => {
    if (!settings) return;
    const r = await window.forge.saveSettings(settings);
    setSaved(r.warning ? `已保存（${r.warning}）` : '已保存（Key 已加密存储）');
    setTimeout(() => setSaved(''), 4000);
  }, [settings]);

  const runTest = useCallback(async (which: 'ark' | 'speech') => {
    setTesting(which);
    try {
      const r = which === 'ark' ? await window.forge.testArk() : await window.forge.testSpeech();
      (which === 'ark' ? setArkTest : setSpeechTest)(r);
    } finally { setTesting(null); }
  }, []);

  const doSuggest = useCallback(async () => {
    setThinkingTopics(true); setTopics([]);
    try {
      setTopics(await window.forge.suggestTopics(cfg.templateId, topicHint));
    } catch (e) {
      setLogs(prev => [...prev, `❌ 选题失败：${(e as Error).message}`]);
    } finally { setThinkingTopics(false); }
  }, [cfg.templateId, topicHint]);

  const generate = useCallback(async () => {
    if (!cfg.topic.trim()) { alert('请先填写故事主题'); return; }
    setBusy(true); setStages({}); setLogs([]); setScript(''); setResult(null);
    try {
      const r = await window.forge.runProject(cfg);
      setResult(r);
      void refreshProjects();
    } catch (e) {
      setLogs(prev => [...prev, `❌ ${(e as Error).message ?? String(e)}`]);
    } finally { setBusy(false); }
  }, [cfg, refreshProjects]);

  // AI 策划选题卡 → 带入新建项目（选题 + 策划要点一并注入写稿）
  const useCard = useCallback((card: TopicCard, brief: string) => {
    setCfg(c => ({ ...c, templateId: card.templateId, topic: card.topic, brief }));
    setTab('project');
    setBriefNotice('已带入 AI 策划结论：选题与策划要点已就位，确认声音和画质后即可生成。');
  }, []);

  if (auth === null) {
    return <div className="grid h-full place-items-center text-dim">正在校验授权…</div>;
  }
  if (!auth.authenticated) {
    return <LoginGate notice={auth.message} onAuthed={setAuth} />;
  }
  if (!settings) {
    return <div className="grid h-full place-items-center text-dim">加载中…</div>;
  }

  return (
    <div className="flex h-full w-full overflow-hidden">
      <aside className="flex w-56 shrink-0 flex-col gap-1.5 border-r border-line bg-nav p-4">
        <div className="px-2.5 pb-4 text-lg font-bold text-ink">
          映卷
          <small className="block text-[11px] font-normal tracking-[0.2em] text-dim">REELBOOK</small>
        </div>
        {NAV.map(n => (
          <button key={n.id}
            className={`rounded-lg px-3 py-2.5 text-left text-sm transition-colors ${
              tab === n.id
                ? 'bg-brand/10 font-semibold text-brand-deep'
                : 'text-dim hover:bg-panel hover:text-ink'
            }`}
            onClick={() => setTab(n.id)}>
            {n.label}
          </button>
        ))}
        <div className="mt-auto flex flex-col gap-1 px-2.5">
          {!auth.bypass && (
            <div className="text-[11px] leading-relaxed text-dim">
              {auth.cdkMasked}
              {auth.expiresAt && <> · 至 {new Date(auth.expiresAt).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}</>}
            </div>
          )}
          <button className="self-start text-[11px] text-dim hover:text-err" onClick={() => void doLogout()}>
            退出登录
          </button>
          <div className="text-[11px] text-dim">映卷 v1.1</div>
        </div>
      </aside>

      {/* 内容区：唯一滚动容器，滚动条贴内容区右缘；聊天页自管滚动，占满高度 */}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className={`mx-auto w-full px-10 py-8 flex flex-col gap-4 ${
          tab === 'settings' ? 'max-w-2xl'
            : tab === 'chat' ? 'max-w-5xl h-full overflow-hidden'
              : tab === 'pub' ? 'max-w-5xl' : 'max-w-4xl'
        }`}>

          {tab === 'chat' && <Chat onUseCard={useCard} />}

          {tab === 'pub' && (
            <Publish preselect={pubPreselect} onConsumePreselect={() => setPubPreselect(null)} />
          )}

          {tab === 'project' && (
            <>
              {briefNotice && (
                <div className="flex items-center justify-between rounded-xl border border-brand/30 bg-brand/5 px-4 py-2.5 text-[13px] text-brand-deep">
                  <span>✨ {briefNotice}</span>
                  <button className="text-xs text-dim hover:text-ink" onClick={() => setBriefNotice('')}>关闭</button>
                </div>
              )}
              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">1 · 选故事主题模板</h2>
                <div className="grid grid-cols-3 gap-2.5">
                  {templates.map(t => (
                    <button key={t.id}
                      className={`flex flex-col gap-1.5 rounded-xl border p-3.5 text-left transition-all ${
                        cfg.templateId === t.id
                          ? 'border-brand bg-brand/5 ring-1 ring-brand'
                          : 'border-line bg-panel hover:border-brand'
                      }`}
                      onClick={() => setCfg(c => ({ ...c, templateId: t.id }))}>
                      <b className="text-[15px]">{t.name}</b>
                      <span className="min-h-[34px] text-xs text-dim">{t.desc}</span>
                      <em className="text-[11px] not-italic text-brand-deep">画风：{t.styleName} · 约 {t.words} 字</em>
                    </button>
                  ))}
                </div>
              </section>

              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">2 · 填主题，选声音和画质</h2>
                <textarea className="field resize-y" rows={3}
                  placeholder="例如：张居正考成法改革 ／ 阮玲玉的一生 ／ 带货《以日为鉴》：日本衰退三十年对当下的镜鉴"
                  value={cfg.topic} onChange={e => setCfg(c => ({ ...c, topic: e.target.value }))} />
                {cfg.brief && (
                  <div className="mt-2.5 rounded-lg border border-line bg-panel p-3">
                    <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-dim">
                      <span>AI 策划要点（写稿时一并参考，可编辑）</span>
                      <button className="font-normal hover:text-err"
                        onClick={() => setCfg(c => ({ ...c, brief: '' }))}>移除</button>
                    </div>
                    <textarea className="field resize-y bg-white text-[13px]" rows={6}
                      value={cfg.brief} onChange={e => setCfg(c => ({ ...c, brief: e.target.value }))} />
                  </div>
                )}
                <div className="mt-2.5 flex items-center gap-3">
                  <button className="btn shrink-0" disabled={thinkingTopics} onClick={() => void doSuggest()}>
                    {thinkingTopics ? '构思选题中…' : '💡 没思路？按模板 DNA 出 5 个选题'}
                  </button>
                  <input className="field" placeholder="方向关键词（可选，如：唐代女性 / 明朝权臣 / 失业潮）"
                    value={topicHint} onChange={e => setTopicHint(e.target.value)} />
                </div>
                {topics.length > 0 && (
                  <div className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-2">
                    {topics.map(t => (
                      <button key={t.title}
                        className="flex flex-col gap-1 rounded-lg border border-line bg-panel px-3 py-2.5 text-left hover:border-brand"
                        onClick={() => { setCfg(c => ({ ...c, topic: t.title })); }}>
                        <b className="text-[13px]">{t.title}</b>
                        <span className="text-[11px] text-ink/80">{t.angle}</span>
                        <em className="text-[11px] not-italic text-dim">{t.why}</em>
                      </button>
                    ))}
                  </div>
                )}
                <div className="mt-4 grid grid-cols-2 gap-4">
                  <label className="flex flex-col gap-1.5 text-xs text-dim">配音声音
                    <select className="field" value={cfg.voiceId} onChange={e => setCfg(c => ({ ...c, voiceId: e.target.value }))}>
                      {voices.map(v => <option key={v.id} value={v.id}>{v.name}（{v.tag}）</option>)}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1.5 text-xs text-dim">配图模型
                    <select className="field" value={cfg.imageModelId} onChange={e => setCfg(c => ({ ...c, imageModelId: e.target.value }))}>
                      {models.map(m => <option key={m.id} value={m.id}>{m.name} · {m.price}</option>)}
                    </select>
                  </label>
                </div>
                <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-dim">
                  <input type="checkbox" className="mt-0.5" checked={!!cfg.coverTemplateId}
                    onChange={e => setCfg(c => ({ ...c, coverTemplateId: e.target.checked ? 'ink-gold' : undefined }))} />
                  <span>自动生成封面（AI 拟断言标题 + 水墨底图压大字，≈¥0.13/条；失败不影响成片，作品库可补做/换模板）</span>
                </label>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button className="btn btn-primary" disabled={busy} onClick={() => void generate()}>
                    {busy ? '生成中…' : '🚀 一键生成成片'}
                  </button>
                  {busy && <button className="btn btn-danger" onClick={() => window.forge.cancelProject()}>取消</button>}
                </div>
                {cfg.templateId === 'book' && (
                  <p className="hint mt-2">书单模板：主题写「书名 + 一句话卖点」，例：《以日为鉴》，讲日本衰退三十年对当下的镜鉴</p>
                )}
              </section>

              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">3 · 生成进度</h2>
                <div className="mb-3 flex flex-col gap-1.5">
                  {STAGE_ORDER.map(s => {
                    const st = stages[s.id];
                    return (
                      <div key={s.id}
                        className={`grid grid-cols-[110px_1fr_160px] items-center gap-2.5 rounded-lg bg-panel px-3 py-2 ${
                          st?.status === 'error' ? 'text-err' : st?.status === 'done' ? 'text-ink' : 'text-dim'
                        }`}>
                        <span className={`font-semibold ${st?.status === 'done' ? 'text-ok' : ''}`}>{s.label}</span>
                        <span className="truncate">{st?.message ?? (busy ? '排队中' : '—')}</span>
                        {st?.pct !== undefined
                          ? <span className="block h-1.5 overflow-hidden rounded-full bg-line">
                              <i className="block h-full rounded-full bg-brand transition-[width] duration-200"
                                style={{ width: `${st.pct}%` }} />
                            </span>
                          : <span />}
                      </div>
                    );
                  })}
                </div>
                <div className="max-h-40 overflow-y-auto rounded-lg bg-panel p-3 font-mono text-[11px] leading-relaxed text-dim" ref={setLogRef}>
                  {logs.map((l, i) => <div key={i}>{l}</div>)}
                </div>
              </section>

              {script && !busy && !result && (
                <section className="card">
                  <h2 className="mb-3 text-[15px] font-semibold">稿件预览</h2>
                  <pre className="m-0 whitespace-pre-wrap rounded-lg bg-panel p-3.5 font-sans text-sm">{script}</pre>
                </section>
              )}

              {result && (
                <section className="card border-ok/40">
                  <h2 className="mb-3 text-[15px] font-semibold">✅ 成片完成</h2>
                  <video src={`file:///${result.finalPath.replace(/\\/g, '/')}`} controls
                    className="mb-3 block aspect-[9/16] w-[270px] rounded-xl bg-black" />
                  <div className="flex flex-wrap items-center gap-3">
                    <button className="btn btn-primary" onClick={() => window.forge.reveal(result.finalPath)}>📁 打开成片位置</button>
                    <button className="btn" onClick={() => window.forge.reveal(result.dir)}>查看全部素材</button>
                  </div>
                  <p className="hint mt-2">成片 {result.duration.toFixed(1)}s · 字幕已烧录 · 高级用户可用素材目录（图片/SRT/配音）导入剪映精修</p>
                </section>
              )}
            </>
          )}

          {tab === 'library' && (
            detail ? (
              <ProjectDetail info={detail} imageModelId={cfg.imageModelId}
                onBack={() => { setDetail(null); void refreshProjects(); }} onChanged={refreshProjects}
                onPlanPublish={(p) => { setPubPreselect(p); setTab('pub'); }} />
            ) : (
              <>
                <section className="card">
                  <h2 className="mb-3 text-[15px] font-semibold">
                    📚 作品库
                    <small className="ml-1.5 text-xs font-normal text-dim">
                      共 {projects.length} 条 · 成片 {projects.filter(p => p.hasFinal).length} 条 · 点卡片进入详情
                    </small>
                  </h2>
                  {projects.length === 0 && <p className="hint">还没有作品。回「新建项目」生成第一条吧。</p>}
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-2">
                    {projects.map(p => (
                      <button key={p.dir}
                        className="rounded-lg border border-line bg-panel p-1.5 pb-2 text-left transition-colors hover:border-brand"
                        onClick={() => setDetail(p)}>
                        <div className="relative overflow-hidden rounded-md bg-panel2" style={{ aspectRatio: '9/16' }}>
                          {p.coverPath
                            ? <img src={fileUrl(p.coverPath)} alt="" className="absolute inset-0 h-full w-full object-cover" />
                            : <div className="grid h-full w-full place-items-center text-[10px] text-dim">无封面</div>}
                          {p.publishCount > 0 && (
                            <span className="absolute left-1 top-1 rounded-full bg-brand/90 px-1.5 py-0.5 text-[8.5px] font-semibold text-white">文案 · {p.publishCount} 平台</span>
                          )}
                          {p.hasFinal && (
                            <span className="absolute inset-0 m-auto grid h-6 w-6 place-items-center rounded-full border border-white/50 bg-black/25 text-[9px] text-white">▶</span>
                          )}
                        </div>
                        <b className="mt-1.5 block line-clamp-2 text-[11.5px] leading-snug">{p.topic}</b>
                        <span className="block text-[9.5px] text-dim">{p.createdAt.replace(/-/g, '/').slice(0, 16).replace('T', ' ')}</span>
                        <em className={`text-[9.5px] not-italic ${p.hasFinal ? 'text-ok' : 'text-dim'}`}>
                          {p.hasFinal ? `✅ 成片 ${p.duration}s` : '⏸ 未完成'}
                        </em>
                      </button>
                    ))}
                  </div>
                  {projects.length > 0 && (
                    <p className="hint mt-2.5">卡片上的「文案 · N 平台」红标 = 已生成发布文案的平台数；播放成片请进详情页点击封面。</p>
                  )}
                </section>
              </>
            )
          )}

          {tab === 'settings' && (
            <>
              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">
                  火山引擎账号 <small className="text-xs font-normal text-dim">同一平台，两类能力各一把 Key</small>
                </h2>

                <div className="mb-4 flex flex-wrap items-center gap-2">
                  {[
                    { k: '写稿', ok: !!arkTest?.ok },
                    { k: '生图', ok: !!arkTest?.ok },
                    { k: '配音', ok: !!speechTest?.ok },
                  ].map(c => (
                    <span key={c.k}
                      className={`rounded-full border px-3 py-1 text-xs ${
                        arkTest || speechTest
                          ? c.ok ? 'border-ok/50 bg-[#e9f8ef] font-semibold text-ok' : 'border-line text-dim'
                          : 'border-line bg-panel text-dim'
                      }`}>
                      {c.ok ? '✓' : '·'} {c.k}
                    </span>
                  ))}
                  <button className="btn" disabled={testing !== null}
                    onClick={() => { void runTest('ark'); void runTest('speech'); }}>
                    {testing ? '测试中…' : '一键测试全部'}
                  </button>
                </div>

                <label className="mb-1.5 block text-[13px] font-semibold">
                  方舟 API Key —— 写稿 + AI 生图
                  {detectKeyType(settings.arkApiKey) === 'ark' && <span className="ml-1 font-normal text-ok">（已识别 ✓）</span>}
                </label>
                <input type="password" className="field" placeholder="ark-…（方舟控制台创建）" value={settings.arkApiKey}
                  onChange={e => setSettings({ ...settings, arkApiKey: e.target.value })} />
                {settings.arkApiKey && detectKeyType(settings.arkApiKey) === 'speech' && (
                  <p className="mt-1.5 text-xs text-err">这把是语音 Key（配音用）。写稿/生图需要方舟控制台的 ark- 开头 Key。</p>
                )}
                <p className="hint mt-1.5">
                  控制台：<a className="text-brand-deep underline-offset-2 hover:underline" href="#"
                    onClick={e => { e.preventDefault(); window.forge.openExternal('https://console.volcengine.com/ark/region:ark+cn-beijing/openManager'); }}>console.volcengine.com/ark</a>
                  {' '}· 需开通「视觉模型」（Seedream 任一版本）
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button className="btn" disabled={testing === 'ark'} onClick={() => void runTest('ark')}>
                    {testing === 'ark' ? '测试中…' : '测试写稿+生图（免费）'}
                  </button>
                  {arkTest && <span className={`text-xs ${arkTest.ok ? 'text-ok' : 'text-err'}`}>{arkTest.message}</span>}
                </div>

                <label className="mb-1.5 mt-5 block text-[13px] font-semibold">
                  语音 API Key —— 豆包配音
                  {detectKeyType(settings.speechApiKey) === 'speech' && <span className="ml-1 font-normal text-ok">（已识别 ✓）</span>}
                </label>
                <input type="password" className="field" placeholder="语音控制台创建的 API Key" value={settings.speechApiKey}
                  onChange={e => setSettings({ ...settings, speechApiKey: e.target.value })} />
                {settings.speechApiKey && detectKeyType(settings.speechApiKey) === 'ark' && (
                  <p className="mt-1.5 text-xs text-err">这把是方舟 Key（写稿/生图用）。配音 Key 需在语音控制台单独创建——两把 Key 目前相互独立（语音服务尚未并入方舟统一鉴权）。</p>
                )}
                <p className="hint mt-1.5">
                  控制台：<a className="text-brand-deep underline-offset-2 hover:underline" href="#"
                    onClick={e => { e.preventDefault(); window.forge.openExternal('https://console.volcengine.com/speech/new'); }}>console.volcengine.com/speech/new</a>
                  {' '}· 开通「语音大模型」后创建 API Key
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button className="btn" disabled={testing === 'speech'} onClick={() => void runTest('speech')}>
                    {testing === 'speech' ? '测试中…' : '测试配音（合成 2 字，费用忽略不计）'}
                  </button>
                  {speechTest && <span className={`text-xs ${speechTest.ok ? 'text-ok' : 'text-err'}`}>{speechTest.message}</span>}
                </div>
              </section>

              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">
                  文本模型 <small className="text-xs font-normal text-dim">（写稿用，一般不用改）</small>
                </h2>
                <input className="field" value={settings.llmModel} onChange={e => setSettings({ ...settings, llmModel: e.target.value })} />
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button className="btn btn-primary" onClick={() => void save()}>保存设置</button>
                  {saved && <span className="text-xs text-ok">{saved}</span>}
                </div>
              </section>

              <section className="card">
                <h2 className="mb-3 text-[15px] font-semibold">费用与依赖说明</h2>
                <ul className="hint list-disc space-y-1 pl-5">
                  <li>配音与生图按火山官方计费从你的账户扣费，本软件不加价；一条 60s 视频约 ¥1~2。</li>
                  <li>字幕对齐在本地完成（Coli / sherpa-onnx），首次运行会下载约 200MB 识别模型，之后离线可用。</li>
                  <li>成片渲染在本机 GPU 完成：1080×1920 / 30fps / H.264 + AAC。</li>
                  <li>API Key 通过系统级加密（DPAPI）保存在本机，不上传任何服务器。</li>
                  <li>本机需安装 FFmpeg（混流用）与 Node.js（本地识别用）。</li>
                </ul>
              </section>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

export default App;
