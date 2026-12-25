// 封面压字（纯函数，无 Electron 依赖）：底图 → 1080×1920 → drawtext 两层标题 → PNG
// 对标号封面公式：主标题（断言，纵向 28% 起）+ 副题（落点，纵向 78% 起），黄字黑边，缩略图可读优先
//
// ⚠️ Windows 盘符路径在 ffmpeg filtergraph 里要过两层转义（filtergraph 解析 + 选项解析），
// 引号/反斜杠各种写法都会被不同版本咬掉冒号 —— 一律用 cwd=dir + 相对路径规避：
// 字体复制为 dir/.cover-font.<ext>，输入/输出/文本文件全部用 dir 内的相对名。
import { copyFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import type { CoverSpec, CoverTemplateDef } from '../../shared/types';

export class CoverDrawError extends Error {}

/** 模板色值 #RRGGBB → ffmpeg 0xRRGGBB（filter 参数里最稳的写法） */
function ffColor(c: string): string {
  return c.startsWith('#') ? `0x${c.slice(1)}` : c;
}

/** 中文字宽 ≈ 字号；按最长行字数算字号，保证 1080 宽度内不溢出，同时尽量大 */
function fitFontsize(lines: string[], min: number, max: number): number {
  const maxLen = Math.max(1, ...lines.map(l => [...l].length));
  return Math.max(min, Math.min(max, Math.floor(980 / maxLen)));
}

function drawtextFilter(opts: {
  fontName: string; textName: string; fontsize: number; color: string; border: string;
  borderw: number; y: string;
}): string {
  return `drawtext=${[
    `fontfile=${opts.fontName}`,
    `textfile=${opts.textName}`,
    `fontsize=${opts.fontsize}`,
    `fontcolor=${ffColor(opts.color)}`,
    `borderw=${opts.borderw}`,
    `bordercolor=${ffColor(opts.border)}`,
    'x=(w-text_w)/2',
    `y=${opts.y}`,
  ].join(':')}`;
}

/**
 * 压字合成：文本经临时 textfile 传入（规避中文标点转义），每行一个 drawtext（各自居中），
 * 主标题纵向 28% 起可两行、副题纵向 78% 起可两行。
 * @param bgName dir 内的底图相对名（cover-bg.png）；输出默认 cover.png
 */
export function drawCoverImage(opts: {
  ffmpegBin: string;
  dir: string;
  spec: CoverSpec;
  template: CoverTemplateDef;
  fontPath: string;      // 字体绝对路径（来源任意盘）；内部复制为 dir 内相对名
  bgName: string;
  outputFile?: string;   // dir 内相对名，默认 cover.png
}): string {
  const { ffmpegBin, dir, spec, template, fontPath, bgName } = opts;
  if (!fontPath || !existsSync(fontPath)) throw new CoverDrawError('封面字体缺失');
  const titleLines = spec.title.split(/\n/).map(s => s.trim()).filter(Boolean).slice(0, 2);
  const subLines = spec.subtitle.split(/\n/).map(s => s.trim()).filter(Boolean).slice(0, 2);
  if (!titleLines.length) throw new CoverDrawError('封面主标题为空');

  // 字体复制进 dir（相对路径避开盘符冒号转义；8MB 级复制耗时忽略不计）
  const fontName = `.cover-font${fontPath.toLowerCase().endsWith('.ttf') ? '.ttf' : '.otf'}`;
  copyFileSync(fontPath, join(dir, fontName));

  const tFs = fitFontsize(titleLines, 64, 150);
  const sFs = fitFontsize(subLines, 44, 88);
  const filters: string[] = [];
  const temps: string[] = [fontName];
  titleLines.forEach((_, i) => {
    const tn = `.cover-t${i}.txt`;
    writeFileSync(join(dir, tn), titleLines[i], 'utf8');
    temps.push(tn);
    filters.push(drawtextFilter({
      fontName, textName: tn, fontsize: tFs, color: template.titleColor,
      border: template.titleBorder, borderw: Math.max(6, Math.round(tFs * 0.11)),
      y: `h*0.28+${i}*${Math.round(tFs * 1.28)}`,
    }));
  });
  subLines.forEach((_, i) => {
    const tn = `.cover-s${i}.txt`;
    writeFileSync(join(dir, tn), subLines[i], 'utf8');
    temps.push(tn);
    filters.push(drawtextFilter({
      fontName, textName: tn, fontsize: sFs, color: template.subColor,
      border: template.subBorder, borderw: Math.max(4, Math.round(sFs * 0.12)),
      y: `h*0.78+${i}*${Math.round(sFs * 1.3)}`,
    }));
  });

  const outName = opts.outputFile ?? 'cover.png';
  const r = spawnSync(ffmpegBin,
    ['-y', '-v', 'error', '-i', bgName, '-vf', `scale=1080:1920,${filters.join(',')}`,
      '-frames:v', '1', outName],
    { encoding: 'utf8', timeout: 120_000, cwd: dir });
  for (const tn of temps) { try { unlinkSync(join(dir, tn)); } catch { /* ignore */ } }
  if (r.status !== 0) throw new CoverDrawError(`封面压字失败：${(r.stderr || '').slice(-300)}`);
  if (!existsSync(join(dir, outName))) throw new CoverDrawError('封面压字未产出文件');
  return join(dir, outName);
}
