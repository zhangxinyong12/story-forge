// 方舟（Ark）OpenAI 兼容接口：LLM 写稿 / 分镜
import type { Settings } from '../../shared/types';

export class LlmError extends Error {}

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
