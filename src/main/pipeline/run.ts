// 管线编排：写稿 → 配音 → 对齐/字幕 → 拆镜 → 生图 → 封面 → 渲染 → 混流
import { app } from 'electron';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { GenerateConfig, ProgressEvent, ProjectResult, Shot, SubtitleCue } from '../../shared/types';
import { loadSettings } from '../store';
import { TEMPLATES, VOICES } from '../templates';
import { writeScript } from './write';
import { synthesize, validateAudio } from './tts';
import { transcribe } from './align';
import { buildSubtitles } from './subtitles';
import { buildShots } from './storyboard';
import { generateImage } from './images';
import { autoCover } from './cover';
import { renderVideo } from './render';
import { ffmpegBin } from '../binPaths';

export class CancelledError extends Error {}
let cancelled = false;
export function cancelRun(): void { cancelled = true; }
const check = (): void => { if (cancelled) throw new CancelledError('已取消'); };

type Emit = (e: ProgressEvent) => void;

const STAGE_LABEL: Record<string, string> = {
  write: '写稿', tts: '配音', align: '字幕对齐', storyboard: '分镜',
  images: '配图', cover: '封面', render: '渲染成片', done: '完成',
};
export function stageLabel(s: string): string { return STAGE_LABEL[s] ?? s; }

export async function runProject(cfg: GenerateConfig, emit: Emit): Promise<ProjectResult> {
  cancelled = false;
  const settings = loadSettings();
  const template = TEMPLATES.find(t => t.id === cfg.templateId) ?? TEMPLATES[0];
  const voice = VOICES.find(v => v.id === cfg.voiceId) ?? VOICES[0];
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const slug = (cfg.topic || template.name).replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 20) || 'project';
  const dir = join(app.getPath('userData'), 'projects', `${stamp}-${slug}`);
  mkdirSync(dir, { recursive: true });

  // 1. 写稿
  emit({ stage: 'write', status: 'start', message: '正在按模板写作…' });
  check();
  const script = (cfg.scriptOverride?.trim()) || await writeScript(settings, template, cfg.topic, cfg.brief);
  writeFileSync(join(dir, 'script.md'), `# ${template.name} · ${cfg.topic}\n\n${script}\n`, 'utf8');
  writeFileSync(join(dir, 'narration.txt'), script, 'utf8');
  emit({ stage: 'write', status: 'done', message: `稿件完成（${[...script].length} 字）`, script });

  // 2. 配音（付费请求：用户点击生成即视为确认本期音色与朗读范围）
  emit({ stage: 'tts', status: 'start', message: `正在合成配音（${voice.name}）…` });
  check();
  await synthesize({
    text: script, apiKey: settings.speechApiKey,
    profile: { speaker: voice.id, resourceId: voice.resourceId, speechRate: voice.speechRate ?? 0 },
    output: join(dir, 'narration.mp3'),
    onFirstAudio: () => emit({ stage: 'tts', status: 'progress', message: '已接通语音服务，音频传输中…' }),
  });
  const { duration } = validateAudio(join(dir, 'narration.mp3'));
  writeFileSync(join(dir, 'narration.mp3.voice.json'),
    JSON.stringify({ speaker: voice.id, resourceId: voice.resourceId, speechRate: voice.speechRate ?? 0, duration, chars: [...script].length }, null, 2), 'utf8');
  emit({ stage: 'tts', status: 'done', message: `配音完成（${duration.toFixed(1)} 秒）` });

  // 3. 对齐 + 字幕（本地 Coli，首次运行会下载识别模型）
  emit({ stage: 'align', status: 'start', message: '正在本地转写并对齐时间轴…' });
  check();
  const coli = await transcribe(join(dir, 'narration.mp3'), m => emit({ stage: 'align', status: 'progress', message: m }));
  const track = buildSubtitles(script, coli);
  writeFileSync(join(dir, 'subtitles.srt'), track.srt, 'utf8');
  emit({ stage: 'align', status: 'done', message: `字幕完成（${track.cues.length} 条）` });

  // 4. 分镜
  emit({ stage: 'storyboard', status: 'start', message: '正在拆分镜头…' });
  check();
  const shots: Shot[] = await buildShots(settings, script, track.cues, duration, template.stylePrompt,
    m => emit({ stage: 'storyboard', status: 'progress', message: m }));
  writeFileSync(join(dir, 'storyboard.json'), JSON.stringify({ template: template.id, voice: voice.id, shots }, null, 2), 'utf8');
  emit({ stage: 'storyboard', status: 'done', message: `分镜完成（${shots.length} 镜）` });

  // 5. 配图
  emit({ stage: 'images', status: 'start', message: `正在生成 ${shots.length} 张配图（${cfg.imageModelId}）…` });
  check();
  for (let i = 0; i < shots.length; i++) {
    check();
    const file = join(dir, `${shots[i].id}.png`);
    await generateImage(settings, cfg.imageModelId, shots[i].visual, file);
    shots[i].image = file;
    emit({ stage: 'images', status: 'progress', message: `${shots[i].id} 完成`, pct: Math.round((i + 1) / shots.length * 100) });
  }
  emit({ stage: 'images', status: 'done', message: '配图完成' });

  // 5.5 自动封面（LLM 拟标题 + AI 底图 + 压字 → cover.png）：失败不阻塞成片，作品库可补生成
  if (cfg.coverTemplateId) {
    emit({ stage: 'cover', status: 'start', message: '正在生成封面（AI 拟标题 + 压字）…' });
    try {
      await autoCover(dir, { templateId: cfg.coverTemplateId, imageModelId: cfg.imageModelId });
      emit({ stage: 'cover', status: 'done', message: '封面完成（cover.png）' });
    } catch (e) {
      emit({ stage: 'cover', status: 'error', message: `封面生成失败（不影响成片，可稍后在作品库补做）：${(e as Error).message}` });
    }
  }

  // 6. 渲染（WebCodecs 硬件编码 + ffmpeg 混入配音）
  emit({ stage: 'render', status: 'start', message: '正在渲染成片（运镜 + 烧录字幕）…' });
  check();
  const fps = 30;
  const totalFrames = Math.ceil(duration * fps) + 2; // 末帧多留 2 帧防音尾截断
  const videoDuration = totalFrames / fps;
  const last = shots[shots.length - 1];
  last.end = videoDuration;
  const videoPath = join(dir, 'video.mp4');
  const buf = await renderVideo({
    width: 1080, height: 1920, fps, duration: videoDuration,
    shots: shots.map((s, i) => ({ id: s.id, start: s.start, end: s.end, zoomIn: i % 2 === 0, pivotY: 0.5, image: s.image! })),
    cues: track.cues,
  }, (pct, message) => emit({ stage: 'render', status: 'progress', message, pct }));
  writeFileSync(videoPath, buf);

  const finalPath = join(dir, 'final.mp4');
  const mux = spawnSync(ffmpegBin(), ['-y', '-v', 'error', '-i', videoPath, '-i', join(dir, 'narration.mp3'),
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', finalPath],
    { encoding: 'utf8', timeout: 600_000 });
  if (mux.status !== 0)
    throw new Error(`混流失败：${(mux.stderr || '').slice(-200)}`);
  writeFileSync(join(dir, 'project.json'), JSON.stringify({
    topic: cfg.topic, templateId: cfg.templateId, voiceId: cfg.voiceId,
    createdAt: new Date().toISOString(), duration: videoDuration, finalPath,
  }, null, 2), 'utf8');
  emit({ stage: 'done', status: 'done', message: '成片完成' });

  return {
    dir, finalPath, scriptPath: join(dir, 'script.md'),
    audioPath: join(dir, 'narration.mp3'), srtPath: join(dir, 'subtitles.srt'), duration: videoDuration,
  };
}
