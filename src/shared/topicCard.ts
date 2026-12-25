// 选题卡协议：解析（围栏 JSON → 对象）与摘要生成（写稿注入用）；主进程冒烟与渲染层共用
import type { TopicCard } from './types';

const FENCE = /```reelbook-card\s*([\s\S]*?)```/g;

const TEMPLATE_IDS: TopicCard['templateId'][] = ['history', 'character', 'book'];

/** 提取消息中的全部选题卡；半截 JSON（流式中途）或字段缺失的块跳过 */
export function extractTopicCards(text: string): TopicCard[] {
  const out: TopicCard[] = [];
  for (const m of text.matchAll(FENCE)) {
    try {
      const raw = JSON.parse(m[1].trim()) as TopicCard;
      if (typeof raw?.topic === 'string' && raw.topic.trim() && TEMPLATE_IDS.includes(raw.templateId)) {
        out.push({
          templateId: raw.templateId,
          topic: raw.topic.trim(),
          angle: String(raw.angle ?? ''),
          hook: String(raw.hook ?? ''),
          outline: Array.isArray(raw.outline) ? raw.outline.map(String) : [],
          research: Array.isArray(raw.research) ? raw.research.map(String) : [],
          notes: String(raw.notes ?? ''),
        });
      }
    } catch { /* 解析失败的块按普通文本处理 */ }
  }
  return out;
}

export const TEMPLATE_NAMES: Record<TopicCard['templateId'], string> = {
  history: '历史叙事',
  character: '人物故事',
  book: '书单带货',
};

/** 选题卡 → 策划要点文本（GenerateConfig.brief，写稿时与 DNA 一并注入） */
export function cardToBrief(card: TopicCard): string {
  const lines: (string | false)[] = [
    `赛道：${TEMPLATE_NAMES[card.templateId]}`,
    `选题：${card.topic}`,
    card.angle && `切入角度：${card.angle}`,
    card.hook && `开头钩子：${card.hook}`,
    card.outline.length > 0 && `结构要点：\n${card.outline.map(s => `- ${s}`).join('\n')}`,
    card.research.length > 0 && `调研要点（生成前建议核实）：\n${card.research.map(s => `- ${s}`).join('\n')}`,
    card.notes && `其他提醒：${card.notes}`,
  ];
  return lines.filter((x): x is string => Boolean(x)).join('\n');
}
