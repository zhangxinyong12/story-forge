// AI 策划对话：陪用户拆选题、出选题卡（含调研计划），一键带入生成流程
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatSession, ChatStreamEvent, TopicCard } from '../shared/types';
import { cardToBrief, extractTopicCards, TEMPLATE_NAMES } from '../shared/topicCard';

interface Props {
  onUseCard: (card: TopicCard, brief: string) => void;
}

const QUICK_STARTS = [
  '我有个模糊的想法，帮我把它拆成能直接开做的选题',
  '帮我找选题：历史赛道，给我几个方向聊聊',
  '我想做书单带货，帮我把一本书策划成故事短视频',
];

type Seg = { kind: 'text'; text: string } | { kind: 'card'; card: TopicCard };

/** 把完成的 AI 消息切成 文本段 + 选题卡段 */
function segments(content: string): Seg[] {
  const out: Seg[] = [];
  const fence = /```reelbook-card\s*([\s\S]*?)```/g;
  let last = 0;
  for (const m of content.matchAll(fence)) {
    if (m.index > last) out.push({ kind: 'text', text: content.slice(last, m.index) });
    const card = extractTopicCards(m[0])[0];
    if (card) out.push({ kind: 'card', card });
    else out.push({ kind: 'text', text: m[0] });   // 字段不合规的块按普通文本兜底
    last = m.index + m[0].length;
  }
  if (last < content.length) out.push({ kind: 'text', text: content.slice(last) });
  return out;
}

function TopicCardView({ card, onUseCard }: { card: TopicCard; onUseCard: Props['onUseCard'] }) {
  return (
    <div className="my-2 rounded-xl border border-brand/30 bg-brand/5 p-4">
      <div className="mb-2 flex items-center gap-2">
        <span className="rounded-full bg-brand px-2 py-0.5 text-[11px] font-semibold text-white">
          {TEMPLATE_NAMES[card.templateId]}
        </span>
        <b className="text-[13px]">选题卡</b>
      </div>
      <div className="text-[15px] font-bold leading-snug">{card.topic}</div>
      {card.angle && <p className="mt-1.5 text-[13px] leading-relaxed text-ink/85">角度：{card.angle}</p>}
      {card.hook && <p className="mt-1 text-[13px] leading-relaxed text-ink/85">钩子：{card.hook}</p>}
      {card.outline.length > 0 && (
        <div className="mt-2.5">
          <div className="mb-1 text-[11px] font-semibold text-dim">结构要点</div>
          <ol className="ml-4 list-decimal space-y-0.5 text-[13px] leading-relaxed text-ink/85">
            {card.outline.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
        </div>
      )}
      {card.research.length > 0 && (
        <div className="mt-2.5 rounded-lg bg-white/80 p-2.5">
          <div className="mb-1 text-[11px] font-semibold text-dim">📋 调研计划（建议完成后再生成）</div>
          <ul className="space-y-1 text-[13px] leading-relaxed text-ink/85">
            {card.research.map((s, i) => (
              <li key={i} className="flex gap-1.5"><span className="shrink-0 text-dim">☐</span><span>{s}</span></li>
            ))}
          </ul>
        </div>
      )}
      {card.notes && <p className="mt-2 text-[12px] leading-relaxed text-dim">备注：{card.notes}</p>}
      <button className="btn btn-primary mt-3" onClick={() => onUseCard(card, cardToBrief(card))}>
        🚀 带着结论去生成
      </button>
    </div>
  );
}

export default function Chat({ onUseCard }: Props) {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [active, setActive] = useState<ChatSession | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const streamRef = useRef('');

  const refreshSessions = useCallback(async () => {
    setSessions(await window.forge.chatListSessions());
  }, []);

  const clearStream = useCallback(() => {
    streamRef.current = '';
    setStreamText('');
  }, []);

  // 流式事件只处理当前活跃会话；done 时把完整回复落回本地消息列表
  useEffect(() => {
    void refreshSessions();
    return window.forge.onChatDelta((e: ChatStreamEvent) => {
      if (e.sessionId !== activeIdRef.current) return;
      if (e.delta) {
        streamRef.current += e.delta;
        setStreamText(streamRef.current);
      }
      if (e.error) {
        setError(e.error);
        setStreaming(false);
      }
      if (e.done) {
        const text = streamRef.current;
        setActive(prev => prev && text
          ? { ...prev, messages: [...prev.messages, { role: 'assistant', content: text, at: new Date().toISOString() }] }
          : prev);
        clearStream();
        setStreaming(false);
        void refreshSessions();
      }
    });
  }, [refreshSessions, clearStream]);

  useEffect(() => {
    activeIdRef.current = active?.id ?? null;
  }, [active]);

  // 新内容自动滚到底
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [active?.messages.length, streamText, streaming, error]);

  const resetView = useCallback(() => {
    setError('');
    clearStream();
    setStreaming(false);
  }, [clearStream]);

  const newChat = useCallback(async () => {
    setActive(await window.forge.chatNewSession());
    resetView();
  }, [resetView]);

  const openSession = useCallback(async (id: string) => {
    const list = await window.forge.chatListSessions();
    setActive(list.find(s => s.id === id) ?? null);
    setSessions(list);
    resetView();
  }, [resetView]);

  const removeSession = useCallback(async (id: string) => {
    if (!window.confirm('删除这段对话？不可恢复。')) return;
    await window.forge.chatDeleteSession(id);
    if (activeIdRef.current === id) setActive(null);
    void refreshSessions();
  }, [refreshSessions]);

  const send = useCallback(async () => {
    const text = input.trim();
    if (!text || streaming) return;
    setError('');
    try {
      let session = active;
      if (!session) {
        session = await window.forge.chatNewSession();
        setActive(session);
      }
      const userMsg = { role: 'user' as const, content: text, at: new Date().toISOString() };
      setActive(prev => prev
        ? { ...prev, messages: [...prev.messages, userMsg], updatedAt: userMsg.at }
        : { ...session!, messages: [userMsg], updatedAt: userMsg.at });
      activeIdRef.current = session.id;
      setInput('');
      clearStream();
      setStreaming(true);
      const r = await window.forge.chatSend(session.id, text);
      if (!r.ok) {
        setError(r.error ?? '发送失败');
        setStreaming(false);
      }
    } catch (e) {
      setError((e as Error).message);
      setStreaming(false);
    }
  }, [input, streaming, active, clearStream]);

  const messages = active?.messages ?? [];
  const cardPending = streaming && streamRef.current.includes('```reelbook-card');

  return (
    <div className="flex h-full min-h-0 w-full gap-4">
      {/* 会话列表 */}
      <aside className="flex w-56 shrink-0 flex-col rounded-xl border border-line bg-card p-3">
        <button className="btn btn-primary w-full justify-center" onClick={() => void newChat()}>＋ 新对话</button>
        <div className="mt-3 min-h-0 flex-1 space-y-1 overflow-y-auto">
          {sessions.map(s => (
            <div key={s.id}
              className={`group flex items-center gap-1 rounded-lg px-2.5 py-2 text-sm transition-colors ${
                active?.id === s.id
                  ? 'bg-brand/10 font-semibold text-brand-deep'
                  : 'text-dim hover:bg-panel hover:text-ink'
              }`}>
              <button className="min-w-0 flex-1 truncate text-left" title={s.title}
                onClick={() => void openSession(s.id)}>{s.title}</button>
              <button className="shrink-0 text-[11px] opacity-0 transition-opacity group-hover:opacity-100 hover:text-err"
                title="删除对话" onClick={() => void removeSession(s.id)}>🗑</button>
            </div>
          ))}
          {sessions.length === 0 && (
            <p className="px-2.5 text-[11px] leading-relaxed text-dim">还没有历史对话。发第一条消息后自动保存。</p>
          )}
        </div>
      </aside>

      {/* 对话区 */}
      <section className="flex min-w-0 flex-1 flex-col rounded-xl border border-line bg-card">
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {messages.length === 0 && !streaming ? (
            <div className="grid h-full place-content-center justify-items-center gap-5 text-center">
              <div>
                <div className="text-3xl">💬</div>
                <h2 className="mt-2 text-[16px] font-semibold">AI 策划师</h2>
                <p className="mx-auto mt-1.5 max-w-md text-[13px] leading-relaxed text-dim">
                  说说你的想法——哪怕只有一句话。我会一步步帮你拆解选题、定调研计划，
                  聊清楚后出一张选题卡，一键带入生成视频。
                </p>
              </div>
              <div className="flex flex-col items-center gap-2">
                {QUICK_STARTS.map(q => (
                  <button key={q}
                    className="rounded-full border border-line bg-panel px-4 py-2 text-[13px] text-ink/80 transition-colors hover:border-brand hover:text-brand"
                    onClick={() => setInput(q)}>{q}</button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {messages.map((m, i) => m.role === 'user' ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[78%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand/10 px-4 py-2.5 text-[13.5px] leading-relaxed">
                    {m.content}
                  </div>
                </div>
              ) : (
                <div key={i} className="flex justify-start">
                  <div className="max-w-[88%] rounded-2xl rounded-bl-md bg-panel px-4 py-3 text-[13.5px] leading-relaxed">
                    {segments(m.content).map((seg, j) => seg.kind === 'text'
                      ? <span key={j} className="whitespace-pre-wrap">{seg.text}</span>
                      : <TopicCardView key={j} card={seg.card} onUseCard={onUseCard} />)}
                  </div>
                </div>
              ))}
              {streaming && (
                <div className="flex justify-start">
                  <div className="max-w-[88%] rounded-2xl rounded-bl-md bg-panel px-4 py-3 text-[13.5px] leading-relaxed">
                    {cardPending
                      ? <span className="text-dim">正在整理选题卡…</span>
                      : <span className="whitespace-pre-wrap">{streamText}</span>}
                    <span className="ml-0.5 inline-block h-4 w-[2px] animate-pulse bg-brand align-middle" />
                  </div>
                </div>
              )}
              {error && <p className="text-center text-xs text-err">{error}</p>}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        <div className="border-t border-line p-4">
          <div className="flex items-end gap-2.5">
            <textarea className="field flex-1 resize-none" rows={2}
              placeholder={active ? '说说你的想法，或回答策划师的问题…' : '直接输入想法开始对话'}
              value={input} disabled={streaming}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
              }} />
            <button className="btn btn-primary shrink-0 px-5" disabled={streaming || !input.trim()}
              onClick={() => void send()}>
              {streaming ? '回复中…' : '发送'}
            </button>
            {streaming && <button className="btn shrink-0" onClick={() => window.forge.chatStop()}>停止</button>}
          </div>
          <p className="mt-2 text-[11px] text-dim">Enter 发送 · Shift+Enter 换行 · 对话按火山官方计费，一轮约几分钱</p>
        </div>
      </section>
    </div>
  );
}
