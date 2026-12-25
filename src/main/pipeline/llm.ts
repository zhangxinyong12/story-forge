// 方舟（Ark）OpenAI 兼容接口：LLM 写稿 / 分镜 / AI 策划对话
import type { Settings } from '../../shared/types';

export class LlmError extends Error {}

export type ChatRole = 'system' | 'user' | 'assistant';

export async function chat(settings: Settings, userPrompt: string, opts?: {
  system?: string; temperature?: number; maxTokens?: number; timeoutMs?: number;
}): Promise<string> {
  if (!settings.arkApiKey) throw new LlmError('尚未配置方舟 API Key（设置页填写后保存）');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts?.timeoutMs ?? 300_000);
  try {
    const resp = await fetch(`${settings.arkBaseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.arkApiKey}` },
      body: JSON.stringify({
        model: settings.llmModel,
        messages: [
          ...(opts?.system ? [{ role: 'system', content: opts.system }] : []),
          { role: 'user', content: userPrompt },
        ],
        temperature: opts?.temperature ?? 0.8,
        max_tokens: opts?.maxTokens ?? 8000,
      }),
    });
    if (!resp.ok) {
      const body = await resp.text();
      throw new LlmError(`LLM 请求失败 HTTP ${resp.status}：${body.slice(0, 300)}`);
    }
    const data = await resp.json() as { choices?: { message?: { content?: string } }[] };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) throw new LlmError('LLM 返回为空');
    return text;
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if ((e as Error).name === 'AbortError') throw new LlmError('LLM 请求超时');
    throw new LlmError(`LLM 请求异常：${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

/** 从模型输出中稳健地取出 JSON 对象（容忍代码围栏与前后闲话） */
export function extractJson<T>(raw: string): T {
  const cleaned = raw.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new LlmError('LLM 输出中未找到 JSON');
  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}

/** 多轮流式对话（AI 策划）：SSE 增量回调；用户中止时返回已收到的部分内容 */
export async function chatStream(settings: Settings, messages: { role: ChatRole; content: string }[], opts?: {
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  idleTimeoutMs?: number;   // 两次增量之间最长等待；默认 120s
}): Promise<string> {
  if (!settings.arkApiKey) throw new LlmError('尚未配置方舟 API Key（设置页填写后保存）');
  const ctrl = new AbortController();
  let stopped = false;    // 用户主动停止
  let timedOut = false;   // 空闲超时
  if (opts?.signal) {
    if (opts.signal.aborted) { stopped = true; ctrl.abort(); }
    else opts.signal.addEventListener('abort', () => { stopped = true; ctrl.abort(); }, { once: true });
  }
  const idleMs = opts?.idleTimeoutMs ?? 120_000;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const armIdle = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { timedOut = true; ctrl.abort(); }, idleMs);
  };
  let full = '';
  try {
    const resp = await fetch(`${settings.arkBaseUrl}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.arkApiKey}` },
      body: JSON.stringify({
        model: settings.llmModel,
        messages,
        stream: true,
        temperature: opts?.temperature ?? 0.7,
        max_tokens: opts?.maxTokens ?? 8000,
      }),
    });
    if (!resp.ok) {
      const body = await resp.text();
      throw new LlmError(`LLM 请求失败 HTTP ${resp.status}：${body.slice(0, 300)}`);
    }
    if (!resp.body) throw new LlmError('LLM 流式响应为空');
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    armIdle();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      armIdle();
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, '');
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const chunk = JSON.parse(payload) as { choices?: { delta?: { content?: string } }[] };
          const piece = chunk.choices?.[0]?.delta?.content ?? '';
          if (piece) { full += piece; opts?.onDelta?.(piece); }
        } catch { /* keep-alive 等非 JSON 行忽略 */ }
      }
    }
    const text = full.trim();
    if (!text) throw new LlmError('LLM 流式返回为空');
    return text;
  } catch (e) {
    if (e instanceof LlmError) throw e;
    if ((e as Error).name === 'AbortError') {
      if (stopped) {
        // 用户停止：已有部分内容则交回给外层保留展示，一点没收到才算失败
        if (full.trim()) return full.trim();
        throw new LlmError('已停止生成');
      }
      throw new LlmError(timedOut ? `LLM 响应超时（${Math.round((opts?.idleTimeoutMs ?? 120_000) / 1000)} 秒无响应）` : 'LLM 请求超时');
    }
    throw new LlmError(`LLM 请求异常：${(e as Error).message}`);
  } finally {
    clearTimeout(idleTimer);
  }
}
