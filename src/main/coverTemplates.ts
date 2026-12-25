// 封面模板表：对标号公式（亮色水墨底 + 黄字黑边两行断言大字）+ 三种变体
// 文字一律代码压印（ffmpeg drawtext），底图 prompt 要求"画面无文字"，杜绝 AI 写错字
import type { CoverTemplateDef } from '../shared/types';

export const COVER_TEMPLATES: CoverTemplateDef[] = [
  {
    id: 'ink-gold',
    name: '水墨清单',
    desc: '对标款：宣纸水墨底 + 黄字黑边，中老年缩略图可读性最强',
    font: 'noto-bold',
    bgPrompt: '，中国传统水墨画，米白宣纸底色，画面明亮干净，主体居中偏下构图，四周大量留白，意境含蓄，竖屏构图，高清细节，画面无文字',
    titleColor: '#FFD84D',
    titleBorder: '#1a1208',
    subColor: '#FFFFFF',
    subBorder: '#1a1208',
  },
  {
    id: 'ink-shu',
    name: '书法金句',
    desc: '留白水墨底 + 毛笔楷书大字，金句卡填充用',
    font: 'mashanzheng',
    bgPrompt: '，中国传统水墨画，宣纸底色大量留白，一枝墨竹或山石点缀边角，文人画意境，素雅，竖屏构图，高清细节，画面无文字',
    titleColor: '#2b2b2b',
    titleBorder: '#f5efdd',
    subColor: '#8a6d3b',
    subBorder: '#f5efdd',
  },
  {
    id: 'festive',
    name: '喜庆红金',
    desc: '红金色调底 + 金字深红边，节庆与情感向',
    font: 'noto-bold',
    bgPrompt: '，中国传统吉祥年画风，正红与鎏金色调，祥云与灯笼纹样点缀，画面喜庆温暖，主体居中，竖屏构图，高清细节，画面无文字',
    titleColor: '#FFE066',
    titleBorder: '#7a1010',
    subColor: '#FFFFFF',
    subBorder: '#7a1010',
  },
  {
    id: 'cinema',
    name: '电影暗色',
    desc: '暗色电影感底 + 白字细边，人物故事/历史模板兼容',
    font: 'noto-bold',
    bgPrompt: '，历史写实风格绘画，电影镜头感，真实光照，沉稳的冷暖色调，戏剧张力，竖屏构图，高清细节，画面无文字',
    titleColor: '#FFFFFF',
    titleBorder: '#0d0d0d',
    subColor: '#E8C878',
    subBorder: '#0d0d0d',
  },
];

export function findCoverTemplate(id: string): CoverTemplateDef {
  return COVER_TEMPLATES.find(t => t.id === id) ?? COVER_TEMPLATES[0];
}
