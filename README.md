# 映卷 ReelBook

一键生成竖屏短视频**成片 MP4**：输入主题 → LLM 写稿 → 豆包配音 → 本地对齐字幕 → AI 配图 → 丝滑运镜渲染 → 直接出片。

```
主题 ──▶ ① 写稿(GLM) ──▶ ② 配音(豆包V3语音) ──▶ ③ 字幕对齐(Coli本地ASR)
     ──▶ ④ 分镜(LLM) ──▶ ⑤ 配图(Seedream) ──▶ ⑥ 渲染(WebCodecs+FFmpeg) ──▶ final.mp4
```

- **不需要剪映**：成片直接渲染（1080×1920 / 30fps / H.264 + AAC，字幕烧录）。
- 高级用户可将项目素材目录（图片 / SRT / narration.mp3）导入剪映精修，软件不做任何限制。

## 使用前提

| 依赖 | 用途 | 获取 |
| --- | --- | --- |
| Node.js ≥ 20 | 运行本地语音识别（Coli） | <https://nodejs.org> |
| FFmpeg（在 PATH） | 音频校验与音视频混流 | `winget install ffmpeg` |
| 火山方舟 API Key | LLM 写稿 + Seedream 生图 | [方舟控制台](https://console.volcengine.com/ark/region:ark+cn-beijing/openManager)（开通视觉模型） |
| 火山语音 API Key | 豆包语音合成 | [语音控制台](https://console.volcengine.com/speech/new)（开通语音大模型） |

费用：配音与生图按火山官方价从**你自己的账户**扣费，本软件不加价。一条 60s 成片约 ¥1~2。
API Key 经系统级加密（Windows DPAPI）保存在本机 `userData/settings.json`，不上传任何服务器。

## 开发

```bash
npm install          # 已配置国内镜像时可加速 electron 下载
npm run build        # esbuild 打包到 dist/
npm start            # 启动应用
npm run typecheck    # 类型检查
npm run smoke:tts    # 冒烟：TTS 协议移植（真实合成 1 句）
npx electron . --smoke-render --img <任意png>   # 冒烟：WebCodecs 渲染
npx electron . --smoke-pipeline --template book --topic "《书名》：一句话卖点"  # 冒烟：全链路（真实计费）
```

## 架构与来源

- `src/main/pipeline/tts.ts` —— 豆包语音大模型 V3 双向流式二进制协议客户端
- `src/main/pipeline/align.ts` / `subtitles.ts` —— 本地转录 + 原文↔转写逐字对齐（字幕文字永远取定稿原文，ASR 只提供时间戳；同音字错误不会上屏）
- `src/renderer/renderWorker.ts` —— WebCodecs 硬件编码渲染器；运镜幅度公式 `amp = min(0.0065×镜长, 0.16)`、缓入缓出铺满整镜、邻镜推拉交替
- `assets/dna/` —— 内置写作方法论（构建时加密打包进发布产物）

## 已知边界（v0.1）

- 音色/模型列表内置（8 音色 × 3 档 Seedream），音色可用性最终以账号开通情况为准；连通性测试按钮可提前验证
- 不含背景音乐；成片即画面+配音+字幕
- 仅 Windows（Coli 模型解压、DPAPI 依赖 Windows；跨平台待适配）
- 打包分发（electron-builder + 内置 FFmpeg）尚未配置，`npm start` 为开发形态
