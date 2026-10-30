// 选题灵感：按模板的选题 DNA 出 5 个选题卡
import type { Settings } from '../../shared/types';
import { buildTopicPrompt } from '../templates';
import { chat, extractJson } from './llm';

export interface TopicCard { title: string; angle: string; why: string }

export async function suggestTopics(settings: Settings, templateId: string, keyword: string): Promise<TopicCard[]> {
  const raw = await chat(settings, buildTopicPrompt(templateId, keyword), {
    system: '你是短视频故事号选题策划。严格只输出 JSON，不输出多余文字。',
    temperature: 0.9, maxTokens: 2000, timeoutMs: 180_000,
  });
  const parsed = extractJson<{ topics?: TopicCard[] }>(raw);
  return (parsed.topics ?? []).slice(0, 5);
}
