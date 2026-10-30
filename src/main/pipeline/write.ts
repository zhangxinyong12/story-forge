// 写稿环节：模板提示词 + LLM
import type { Settings, TemplateDef } from '../../shared/types';
import { buildWriterPrompt } from '../templates';
import { chat } from './llm';

export { buildWriterPrompt as buildWriterPromptText };

export async function writeScript(settings: Settings, template: TemplateDef, topic: string): Promise<string> {
  return chat(settings, `主题：${topic}\n\n请开始写作。`, {
    system: buildWriterPrompt(template), temperature: 0.85, maxTokens: 4000, timeoutMs: 540_000,
  });
}
