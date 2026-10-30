// 共享类型定义（主进程 / 渲染进程 / 预加载脚本共用）

export interface Settings {
  arkApiKey: string;        // 火山方舟 Key：LLM 写稿 + Seedream 生图
  speechApiKey: string;     // 火山语音 Key：豆包 TTS
  llmModel: string;         // 方舟文本模型 ID
  arkBaseUrl: string;       // 方舟 API 基址
}

export interface VoiceDef {
  id: string;       // speaker ID
  name: string;     // 显示名
  tag: string;      // 风格标签
  resourceId: 'seed-tts-2.0';
}

export interface ImageModelDef {
  id: string;
  name: string;
  price: string;    // 每张参考价
}

export interface TemplateDef {
  id: 'history' | 'character' | 'book';
  name: string;
  desc: string;
  words: number;          // 目标字数
  styleName: string;      // 画风名（展示）
  stylePrompt: string;    // 画风提示词尾巴
  dnaFiles: (string | { path: string; max?: number })[];  // vendor DNA 文件；对象形式可限单文件截断长度
  extraPrompt: string;    // 模板自有指令
}

export interface GenerateConfig {
  templateId: TemplateDef['id'];
  topic: string;
  voiceId: string;
  imageModelId: string;
  scriptOverride?: string;   // 用户编辑过的稿件；为空则 LLM 现写
}

export interface SubtitleCue { start: number; end: number; text: string }

export interface Shot {
  id: string;
  anchor: string;     // 对应原文
  visual: string;     // 生图画面描述
  start: number;
  end: number;
  image?: string;     // 项目内图片绝对路径
}

export type StageId =
  | 'write' | 'tts' | 'align' | 'storyboard' | 'images' | 'render' | 'done';

export interface ProgressEvent {
  stage: StageId;
  status: 'start' | 'progress' | 'done' | 'error';
  message: string;
  pct?: number;       // 阶段内 0-100
  script?: string;    // write 完成时附带稿件
}

export interface ProjectResult {
  dir: string;
  finalPath: string;
  scriptPath: string;
  audioPath: string;
  srtPath: string;
  duration: number;
}

export interface ProjectInfo {
  dir: string;
  name: string;
  createdAt: string;      // 从文件夹名时间戳解析
  topic: string;
  templateId: string;
  duration: number;       // 成片秒数；未完成为 0
  hasFinal: boolean;
  coverPath: string;      // S001.png 绝对路径（无图为空）
  finalPath: string;
  publishCount: number;   // 已生成发布文案的平台数（publish.json 条目数）
}

// —— 发布文案包（按平台按需生成，存项目目录 publish.json）——

export interface PlatformDef {
  id: string;
  name: string;
  icon: string;
  tip: string;            // 粘贴指引（详情页灰条展示）
  fields: { label: string; limit: number }[];  // 展示字段；与 PublishKit.texts 一一对应
  weighted: boolean;      // X：中文/全角按 2 字符计重
  tagsMax: number;        // 0 = 不单独出标签组（话题已嵌正文）
}

export interface PublishKit {
  platformId: string;
  genAt: string;          // ISO 时间
  texts: string[];        // 与 PlatformDef.fields 顺序一一对应
  tags: string[];         // 话题/标签（纯文字，不带 #）
  alts: string[];         // 备选标题
}

// —— 渲染任务（主进程 → 渲染 worker）——

export interface RenderJobImage { id: string; png: ArrayBuffer }

export interface RenderJob {
  jobId: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  shots: { id: string; start: number; end: number; zoomIn: boolean; pivotY: number }[];
  cues: SubtitleCue[];
  images: RenderJobImage[];
}

export interface RenderResult { jobId: string; mp4?: ArrayBuffer; error?: string; pct?: number }

// —— 线上授权（卡密激活，复用 douyin-v1 授权服务器）——

export interface AuthState {
  authenticated: boolean;
  cdkMasked: string;      // 掩码卡密（ABCD••••WXYZ）
  expiresAt: string | null; // ISO 时间；null = 永久授权
  deviceCode: string;
  message: string;        // 状态说明/失效原因（登录页横幅直接展示）
  bypass?: boolean;       // 开发模式绕过授权（仅 !app.isPackaged + 环境变量可触发）
}

export interface ReelbookAPI {
  getAuthStatus(): Promise<AuthState>;
  login(cdk: string): Promise<AuthState>;
  heartbeat(): Promise<AuthState>;
  logout(): Promise<AuthState>;
  expireSession(): Promise<AuthState>; // 渲染层本地倒计时到点踢出
}

export interface ForgeAPI {
  getSettings(): Promise<Settings>;
  saveSettings(s: Settings): Promise<{ ok: boolean; warning?: string }>;
  testArk(): Promise<{ ok: boolean; message: string }>;
  testSpeech(): Promise<{ ok: boolean; message: string }>;
  listTemplates(): Promise<TemplateDef[]>;
  listVoices(): Promise<VoiceDef[]>;
  listImageModels(): Promise<ImageModelDef[]>;
  suggestTopics(templateId: string, keyword: string): Promise<{ title: string; angle: string; why: string }[]>;
  listPlatforms(): Promise<PlatformDef[]>;
  getPublishKits(dir: string): Promise<Record<string, PublishKit>>;
  generatePublishKit(dir: string, platformId: string): Promise<PublishKit>;
  savePublishKit(dir: string, kit: PublishKit): Promise<void>;
  copyText(text: string): void;
  listProjects(): Promise<ProjectInfo[]>;
  deleteProject(dir: string): Promise<{ ok: boolean; message: string }>;
  runProject(cfg: GenerateConfig): Promise<ProjectResult>;
  cancelProject(): void;
  onProgress(cb: (e: ProgressEvent) => void): () => void;
  reveal(path: string): void;
  openExternal(url: string): void;
}
