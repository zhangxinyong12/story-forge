// 故事主题模板：写作提示词由内置写作方法论文档（assets/dna，构建时加密打包）驱动
// 结构体系：历史叙事 = 六种结构 × 九种开头钩子；人物故事 = 经典节奏 + A–I 钩子库；带货 = 结尾转化型
import { createDecipheriv } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { app } from 'electron';
import type { ImageModelDef, TemplateDef, VoiceDef } from '../shared/types';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DNA_BUNDLE_KEY } from './dnaKey.generated';

/**
 * DNA 获取：开发态直接读仓库 assets/dna（明文，改文件即时生效）；
 * 发布态读 resources/dna.enc（构建期 AES-256-GCM 加密包，钥匙每次构建随机生成）。
 * 明文 DNA 绝不进安装包——asar 里只有 icon，方法论正文只能通过解密链路拿到。
 */
function dnaText(relPath: string): string | null {
  // 开发态优先：仓库根的明文文件（appPath=项目根）；个别文件缺失属正常（可选 DNA），静默跳过
  try {
    return readFileSync(join(app.getAppPath(), 'assets', 'dna', relPath), 'utf8');
  } catch { /* 打包态或该文件缺失，走加密包 */ }
  return bundleText(relPath);
}

let dnaBundle: Map<string, string> | null = null;

function bundleText(relPath: string): string | null {
  if (!dnaBundle) {
    const encPath = join(process.resourcesPath ?? '', 'dna.enc');
    // dev 下没有加密包属正常态（明文目录已试过），返回 null 交给「整体为空才报错」的 readDna 判断；
    // 加密包存在但解不开才是真故障，必须大声失败。
    if (!existsSync(encPath)) return null;
    try {
      const raw = readFileSync(encPath);
      // 布局 = magic(6) | iv(12) | tag(16) | ciphertext（写入端 scripts/build-dna-bundle.cjs 同一套偏移，两端勿单独改）
      if (raw.subarray(0, 6).toString('utf8') !== 'RBDNA1') throw new Error('dna.enc 魔数不符');
      const iv = raw.subarray(6, 18);
      const tag = raw.subarray(18, 34);
      const ct = raw.subarray(34);
      const decipher = createDecipheriv('aes-256-gcm', Buffer.from(DNA_BUNDLE_KEY, 'hex'), iv);
      decipher.setAuthTag(tag);
      const json = inflateSync(Buffer.concat([decipher.update(ct), decipher.final()])).toString('utf8');
      dnaBundle = new Map(Object.entries(JSON.parse(json) as Record<string, string>));
    } catch (e) {
      throw new Error(`DNA 加密包加载失败（resources/dna.enc）：${(e as Error).message}`);
    }
  }
  return dnaBundle.get(relPath) ?? null;
}

export const VOICES: VoiceDef[] = [
  // 国学/心学赛道主力男声：低沉慢速讲述（-12 ≈ 慢 12%）才有"师者感"，通用播音腔女声一听就是 AI
  { id: 'zh_male_qingcang_uranus_bigtts', name: '擎苍 2.0', tag: '有声书标杆 · 国学讲述', resourceId: 'seed-tts-2.0', speechRate: -12 },
  { id: 'zh_male_youyoujunzi_uranus_bigtts', name: '悠悠君子 2.0', tag: '从容叙述 · 心学开讲', resourceId: 'seed-tts-2.0', speechRate: -12 },
  { id: 'zh_male_dongfanghaoran_uranus_bigtts', name: '东方浩然 2.0', tag: '浩然正气 · 正剧感', resourceId: 'seed-tts-2.0', speechRate: -12 },
  { id: 'zh_male_yuanboxiaoshu_uranus_bigtts', name: '渊博小叔 2.0', tag: '知识讲述 · 大叔感', resourceId: 'seed-tts-2.0', speechRate: -12 },
  { id: 'zh_female_cancan_uranus_bigtts', name: '知性灿灿 2.0', tag: '沉稳知性 · 万金油旁白', resourceId: 'seed-tts-2.0' },
  { id: 'zh_male_ruyaqingnian_uranus_bigtts', name: '儒雅青年 2.0', tag: '书卷气 · 历史正叙', resourceId: 'seed-tts-2.0' },
  { id: 'zh_male_xuanyijieshuo_uranus_bigtts', name: '悬疑解说 2.0', tag: '悬念感 · 强钩子故事', resourceId: 'seed-tts-2.0' },
  { id: 'zh_male_baqiqingshu_uranus_bigtts', name: '霸气青叔 2.0', tag: '气场足 · 有声书向', resourceId: 'seed-tts-2.0' },
  { id: 'zh_male_gaolengchenwen_uranus_bigtts', name: '高冷沉稳 2.0', tag: '克制冷静 · 纪实感', resourceId: 'seed-tts-2.0' },
  { id: 'zh_female_zhixingnv_uranus_bigtts', name: '知性女声 2.0', tag: '温柔理性 · 女性视角', resourceId: 'seed-tts-2.0' },
  { id: 'zh_male_jieshuoxiaoming_uranus_bigtts', name: '解说小明 2.0', tag: '标准解说 · 科普向', resourceId: 'seed-tts-2.0' },
  { id: 'zh_female_wenroushunv_uranus_bigtts', name: '温柔淑女 2.0', tag: '柔和亲切 · 情感向', resourceId: 'seed-tts-2.0' },
];

export const IMAGE_MODELS: ImageModelDef[] = [
  { id: 'doubao-seedream-5-0-flash-260915', name: 'Seedream 5.0-flash（快·省钱）', price: '≈¥0.12/张' },
  { id: 'doubao-seedream-4-5-251128', name: 'Seedream 4.5（均衡）', price: '≈¥0.25/张' },
  { id: 'doubao-seedream-5-0-pro-260628', name: 'Seedream 5.0-pro（高质）', price: '≈¥0.30+/张' },
];

const STYLE_REALISM = '，历史写实风格绘画，自然人物比例，真实光照，细腻柔和的写实质感，沉稳的冷暖色调，竖屏构图，高清细节，画面无文字';
const STYLE_COMIC = '，厚涂历史漫画风格绘画，可见厚涂笔触与雕塑块面感，赭金与焦褐色调，冷暖对比强烈，电影镜头感与戏剧张力，竖屏构图，高清细节，画面无文字';
const STYLE_FILM = '，胶片纪实风格绘画，复古年代质感，细腻颗粒与柔和光影，低饱和冷暖对比，真实人物比例，竖屏构图，高清细节，画面无文字';

/** 读内置方法论 DNA：单文件截断上限，避免盲截关键章节（各 DNA 的总览表都在前部）。整体为空 = 资源链路坏了，宁可报错不给静默降质的稿子。 */
export function readDna(files: { path: string; max?: number }[]): string {
  const parts: string[] = [];
  for (const f of files) {
    const text = dnaText(f.path);
    if (text !== null) parts.push(`【DNA·${f.path.split('/').pop()}】\n${text.slice(0, f.max ?? 20_000)}`);
  }
  if (parts.length === 0) throw new Error('DNA 资源加载失败：assets/dna（开发态）与 dna.enc（发布态）均未命中');
  return parts.join('\n\n');
}

const FACT_RULES = `== 事实规则（优先级最高） ==
- 有依据的事实优先于文风要求；先在心里建事实表，拿不准的数字、引语、情节一律回避，用模糊表述替代，绝不硬编。
- 悬念问句不得暗示未经证实的阴谋、死法或"史官隐瞒"；反转必须有证据支撑。
- 每一版稿件都要能通过"逐句问出处"的检查。`;

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'history',
    name: '历史叙事',
    desc: '把一段历史讲透：九种钩子 × 六种结构组合，严守史实',
    words: 340,
    styleName: '历史写实',
    stylePrompt: STYLE_REALISM,
    dnaFiles: [
      'history-writing/文章结构模板.md',
      'history-writing/开头钩子.md',
      'history-writing/语言DNA.md',
      { path: 'history-writing/写作视角与认知框架.md', max: 3500 },
      { path: 'history-writing/史实与素材.md', max: 6000 },
      { path: 'history-writing/选题与系列.md', max: 3000 },
    ],
    extraPrompt: `写一篇历史叙事口播稿。写作方法（来自上方 DNA，编号不要出现在成稿里）：
1. 内部先选定一种结构骨架（T1 命运回溯 / T2 困局拆解 / T3 主题盘点 / T4 贡献重估 / T5 器物知识），再选定一种开头机制（K1 命运反差 / K2 现场动作与对白悬念 / K3 熟悉评价改判 / K4 条件与行为反差 / K5 名单排除与揭晓 / K6 现实关联与代入 / K7 知识缺口与机制追问）。
2. 开头第一句就给具体信息（人物+异常行动 / 前后对照 / 明确困境），随后加深同一问题，不换题目重复；正文进入兑现路径，不从出生重新讲起；结尾严密兑现开头悬念，不空泛升华。
3. 结构可组合但材料优先，不强行套类型；语言遵循语言 DNA 的短句与节奏。
${FACT_RULES}`,
  },
  {
    id: 'character',
    name: '人物故事',
    desc: '真实人物传奇：钩子先行 → 巅峰数字 → 反转磨难 → 金句收尾',
    words: 340,
    styleName: '厚涂历史漫画',
    stylePrompt: STYLE_COMIC,
    dnaFiles: [
      'characterstory-writing/Writing-DNA.md',
      'characterstory-writing/文章结构模板.md',
      'characterstory-writing/开头钩子DNA.md',
      'characterstory-writing/语言DNA.md',
      'characterstory-writing/写作视角与认知框架.md',
    ],
    extraPrompt: `写一篇真实人物故事口播稿（玉玲人物故事风）。写作方法（来自上方 DNA，编号不要出现在成稿里）：
1. 从 A–I 钩子库中选一类开头（如 A 数字连排炸弹 / B 宿命定格 / C 反常画面先行+揭晓 / D 结局前行+设问 / G 时代对比开场 / I 人生轨迹三段式），在 30~80 字内打开认知缺口。
2. 经典节奏：钩子先行 → 巅峰数字 → "可谁也没想到"反转 → 磨难场景 → 金句收尾。
3. 情感锚点克制：可以有一处"您说……怎么会……"式的叩问，不堆砌苦难；数字必须有把握才精确。
${FACT_RULES}`,
  },
  {
    id: 'book',
    name: '书单带货',
    desc: '变现延伸：完整故事 + 结尾自然转化图书（带货节点 DNA）',
    words: 380,
    styleName: '胶片纪实',
    stylePrompt: STYLE_FILM,
    dnaFiles: [
      'characterstory-writing/带货融入节点DNA.md',
      'characterstory-writing/开头钩子DNA.md',
      'characterstory-writing/语言DNA.md',
    ],
    extraPrompt: `写一条图书带货口播稿，用户会给出一本书（书名/主题/卖点）。按上方带货节点 DNA 的打法：
1. 以一个完整、有钩子的故事为主体（人物或时代故事，与书的主题强相关），故事本身要独立成立；
2. 采用"结尾转化型"：故事讲完后用一句自然过渡引出这本书，再给 2~3 个可验证卖点（作者视角/体量/覆盖议题）；
3. 合规：不用"必买、第一、最好"等绝对化用语；不承诺收益；不虚构书中内容与数据；书名用书名号。
口语化短句，严格控制字数。`,
  },
];

export function buildWriterPrompt(template: TemplateDef): string {
  return `你是顶级短视频口播稿作者。${template.extraPrompt}

== 写作 DNA（严格遵守，来自 57+315 篇爆款逐字稿的蒸馏） ==
${readDna(template.dnaFiles.map(p => typeof p === 'string' ? { path: p } : p))}

== 硬性要求 ==
- 只输出稿件正文本身（纯口播文字），不要标题、小节标记、类型编号或任何解释。
- 字数目标 ${template.words} 字上下（±10%）。
- 全部中文短句，口语化，适合朗读；段落之间空行分隔；不用 Markdown 符号。`;
}

export function buildStoryboardPrompt(script: string, shotCount: number): string {
  return `把下面的口播稿拆成 ${shotCount} 个分镜，为每镜写独立的生图画面描述。
要求：
- anchor：该镜对应的原文片段（直接抄原文，20~40 字）；
- visual：这镜的画面描述（60~90 字），只描述画面内容（人物、动作、场景、光线、氛围、时代细节），不出现任何文字、字幕、logo；
- 相邻镜头的画面主体和景别要有变化（远/中/近交替），人物形象在多镜间保持一致（同一人同一时期同一装束）；
- 第一镜必须是强钩子画面；最后一镜是收束性画面。
只输出 JSON，格式：{"shots":[{"anchor":"...","visual":"..."}]}，共 ${shotCount} 个元素。

口播稿：
${script}`;
}

// —— 选题灵感：按模板的选题 DNA 出 5 个选题卡 ——

const TOPIC_DNA: Record<string, { path: string; max?: number }[]> = {
  history: [
    { path: 'history-writing/选题与系列.md' },
    { path: 'history-writing/新选题卡.md', max: 5000 },
  ],
  character: [
    { path: 'characterstory-writing/选题策略DNA.md', max: 16000 },
  ],
  book: [
    { path: 'characterstory-writing/选题策略DNA.md', max: 10000 },
  ],
};

export function buildTopicPrompt(templateId: string, keyword: string): string {
  const dna = readDna(TOPIC_DNA[templateId] ?? TOPIC_DNA.history);
  return `我是短视频故事号作者，请按下方选题 DNA 给我 5 个选题卡。方向关键词：「${keyword || '不限'}」。
每个选题给：title（一句话选题）、angle（切入角度与开头钩子思路，40字内）、why（为什么值得做，30字内）。
只输出 JSON：{"topics":[{"title":"...","angle":"...","why":"..."}]}

== 选题 DNA ==
${dna}`;
}
