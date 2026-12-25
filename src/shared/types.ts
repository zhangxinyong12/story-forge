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
  speechRate?: number;  // 火山 speech_rate（-50~100，缺省 0）；国学/有声书向男声用 -12 消播音腔的赶稿感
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
  brief?: string;            // AI 策划对话产出的策划要点（选题卡摘要）；写稿时与 DNA 一并参考
  coverTemplateId?: string;  // 自动封面模板（默认 ink-gold）；为空 = 不自动出封面
}

// —— 封面工坊（多模板底图 + 标题压字，存项目目录 cover.json，产物 cover.png）——

export interface CoverTemplateDef {
  id: string;
  name: string;
  desc: string;           // 一句话说明（模板卡展示）
  font: 'noto-bold' | 'mashanzheng';   // 压字字体（binPaths.fontFile 解析）
  bgPrompt: string;       // 底图画风提示词尾巴（AI 底图时拼在意象描述后）
  titleColor: string;     // 主标题填充色（ffmpeg 色值）
  titleBorder: string;    // 主标题描边色
  subColor: string;       // 副题填充色
  subBorder: string;      // 副题描边色
}

/** 用户的封面配置；title/subtitle 为压字文案，bgMode 决定底图来源 */
export interface CoverSpec {
  templateId: string;
  title: string;          // 主标题（断言句，建议 ≤12 字，自动换行按 \n）
  subtitle: string;       // 副题（落点，建议 ≤16 字）
  bgMode: 'ai' | 'shot';  // 底图来源：AI 生成 / 选分镜图
  shotId?: string;        // bgMode='shot' 时的分镜图 id（S001…）
  genAt?: string;         // 最近一次生成时间
}

/** getCoverSpec 返回：当前配置 + 可选底图分镜列表 + 现有封面路径 */
export interface CoverSpecBundle {
  spec: CoverSpec | null;
  shots: { id: string; path: string }[];   // storyboard.json 里的分镜图（无图为空数组）
  coverPath: string;                       // 现有 cover.png 绝对路径，无则空
}

export interface CoverTitleSuggestion {
  title: string;
  subtitle: string;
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
  | 'write' | 'tts' | 'align' | 'storyboard' | 'images' | 'cover' | 'render' | 'done';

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
  coverPath: string;      // 封面图（cover.png 优先，兜底 S001.png）；无图为空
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

// —— AI 策划对话 ————

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  at: string;             // ISO 时间
}

export interface ChatSession {
  id: string;
  title: string;          // 首条用户消息截断；「新对话」= 尚未发过消息
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

/** 选题卡协议：AI 在对话中以 ```reelbook-card 围栏 JSON 输出，渲染层解析成卡片 */
export interface TopicCard {
  templateId: 'history' | 'character' | 'book';
  topic: string;          // 一句话选题
  angle: string;          // 切入角度
  hook: string;           // 开头钩子思路
  outline: string[];      // 结构要点
  research: string[];     // 调研计划（要核实什么+去哪核实）
  notes: string;          // 给写稿阶段的提醒
}

/** 主进程 → 渲染层的流式增量事件 */
export interface ChatStreamEvent {
  sessionId: string;
  delta?: string;         // 增量文本片段
  done?: boolean;         // 本轮回复完成（含用户中止后保留的部分内容）
  error?: string;         // 出错文案（本轮无任何内容时）
}

// —— 视频号多账号自动发布 ————

/** 每账号一个 persist 分区（独立 cookie/存储 = 浏览器级隔离），绑定窗与执行窗共用 */
export interface WxAccount {
  id: string;
  name: string;           // 备注/昵称，可改
  partition: string;      // persist:wxacc-<id>
  boundAt: string;        // 首次绑定时间 ISO
  status: 'bound' | 'unbound' | 'checking';
}

export type PubStatus =
  | 'pending' | 'publishing' | 'done' | 'failed' | 'cancelled' | 'missed';

export interface PubTask {
  id: string;
  accountId: string;
  projectDir: string;     // 作品库项目目录
  videoPath: string;      // final.mp4 绝对路径
  coverPath?: string;     // 自定义封面（cover.png 绝对路径；无则发布页默认截帧）
  title: string;          // 短标题（≤16 字，中文逗号自动转空格）
  description: string;    // 标题和描述（含 # 话题）
  aiLabel: string;        // 内容标注：'含AI生成内容' 等
  scheduleAt: string;     // 定时发布时刻 ISO；immediate 任务 = 创建时刻
  immediate: boolean;     // 立即发布（不走定时选择器）
  status: PubStatus;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: string;
  resultNote?: string;    // 成功特征文本（如「将于…发表」）
  seriesId?: string;      // 所属批量系列（单条任务无）
  seriesIndex?: number;   // 系列内序号（1 起）
}

/** 批量系列计划：每天 N 条、同日相邻间隔 M 分钟，按作品顺序自动展开成任务队列 */
export interface PubSeriesInput {
  accountId: string;
  items: { projectDir: string; videoPath: string; coverPath?: string }[];   // 顺序即发布顺序
  aiLabel: string;
  startDate: string;      // 本地日期 YYYY-MM-DD
  startTime: string;      // 首条时刻 HH:mm
  dailyCount: number;     // 每天条数 1~10
  intervalMin: number;    // 同日相邻两条的间隔分钟（10~720）
}

export interface PubSeries {
  id: string;
  accountId: string;
  createdAt: string;
  startDate: string;
  startTime: string;
  dailyCount: number;
  intervalMin: number;
  titles: string[];       // 按顺序的条目短标题（展示用）
  taskIds: string[];
}

export interface PubTaskInput {
  accountId: string;
  projectDir: string;
  videoPath: string;      // final.mp4 绝对路径（渲染层取 ProjectInfo.finalPath，主进程校验）
  coverPath?: string;     // 自定义封面绝对路径（渲染层取 ProjectInfo.coverPath，主进程校验在项目目录内）
  title: string;
  description: string;
  aiLabel: string;
  immediate: boolean;
  scheduleAt: string;     // immediate=false 时为用户选择的本地时刻
}

export interface PubEvent {
  taskId?: string;
  accountId?: string;
  status?: PubStatus | string;   // 进行中为 'publishing' + message
  message?: string;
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
  chatNewSession(): Promise<ChatSession>;
  chatListSessions(): Promise<ChatSession[]>;
  chatDeleteSession(id: string): Promise<void>;
  chatSend(sessionId: string, text: string): Promise<{ ok: boolean; error?: string }>;
  chatStop(): void;
  onChatDelta(cb: (e: ChatStreamEvent) => void): () => void;
  pubListAccounts(): Promise<WxAccount[]>;
  pubAddAccount(): Promise<{ ok: boolean; account?: WxAccount; message?: string }>;
  pubCheckAccount(id: string): Promise<WxAccount>;
  pubRenameAccount(id: string, name: string): Promise<void>;
  pubRemoveAccount(id: string): Promise<void>;
  pubListTasks(): Promise<PubTask[]>;
  pubCreateTask(input: PubTaskInput): Promise<PubTask>;
  pubCreateSeries(input: PubSeriesInput): Promise<PubSeries>;
  pubUpdateTask(id: string, patch: Partial<Pick<PubTask, 'title' | 'description' | 'scheduleAt' | 'aiLabel'>>): Promise<PubTask>;
  pubCancelTask(id: string): Promise<void>;
  pubRetryTask(id: string): Promise<PubTask>;
  pubRunNow(id: string): Promise<void>;
  pubTaskLogsDir(id: string): Promise<string>;
  onPubEvent(cb: (e: PubEvent) => void): () => void;
  listPlatforms(): Promise<PlatformDef[]>;
  getPublishKits(dir: string): Promise<Record<string, PublishKit>>;
  generatePublishKit(dir: string, platformId: string): Promise<PublishKit>;
  savePublishKit(dir: string, kit: PublishKit): Promise<void>;
  listCoverTemplates(): Promise<CoverTemplateDef[]>;
  getCoverSpec(dir: string): Promise<CoverSpecBundle>;
  saveCoverSpec(dir: string, spec: CoverSpec): Promise<void>;
  suggestCoverTitles(dir: string): Promise<CoverTitleSuggestion>;
  generateCover(dir: string, spec: CoverSpec, imageModelId: string): Promise<{ coverPath: string }>;
  copyText(text: string): void;
  listProjects(): Promise<ProjectInfo[]>;
  deleteProject(dir: string): Promise<{ ok: boolean; message: string }>;
  runProject(cfg: GenerateConfig): Promise<ProjectResult>;
  cancelProject(): void;
  onProgress(cb: (e: ProgressEvent) => void): () => void;
  reveal(path: string): void;
  openExternal(url: string): void;
}
