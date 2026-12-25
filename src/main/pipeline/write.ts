// 写稿环节：模板提示词 + LLM
import type { Settings, TemplateDef } from '../../shared/types';
import { buildWriterPrompt } from '../templates';
import { chat } from './llm';

export { buildWriterPrompt as buildWriterPromptText };

/** 剥掉 LLM 偶发的确认语前缀（"好的，以下是……：" / "已按要求写成……"），口播稿正文不会以这些开头 */
function stripMetaPreamble(script: string): string {
  return script.replace(/^\s*(?:好的|以下是|这是|已|按(?:你|你|您|照)?[^。\n]{0,20}要求)[^。\n！？]*[：:]\s*/, '').trimStart();
}

export async function writeScript(settings: Settings, template: TemplateDef, topic: string, brief?: string): Promise<string> {
  const briefBlock = brief?.trim()
    ? `\n\n== 用户策划结论（来自 AI 策划对话，用户已确认的方向，尽量遵循） ==
${brief.trim()}
- 上述「调研要点」中的待核实事实，把握不足时按上方事实规则用模糊表述回避，不得硬编。`
    : '';
  const script = await chat(settings, `主题：${topic}${briefBlock}\n\n请开始写作。`, {
    system: buildWriterPrompt(template), temperature: 0.85, maxTokens: 4000, timeoutMs: 540_000,
  });
  return stripMetaPreamble(script);
}
