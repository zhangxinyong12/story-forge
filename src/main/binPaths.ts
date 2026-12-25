// 外部二进制定位：开发态用系统 PATH / 仓库 node_modules；打包态用 resources 内置副本。
// 打包产物自带 ffmpeg.exe / node.exe / coli（extraResources），用户机器零依赖。
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';

/** ffmpeg：打包态用 resources/ffmpeg.exe（gyan essentials 6.1.1 副本，npmmirror 镜像下载），开发态走系统 PATH（winget 安装） */
export function ffmpegBin(): string {
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'ffmpeg.exe') : '';
  if (bundled && existsSync(bundled)) return bundled;
  return 'ffmpeg';
}

/**
 * 独立 node（跑 Coli 子进程用）：打包态用 resources/node.exe（与开发机系统 node 同版本的官方副本，
 * ABI 一致零风险）。开发态走系统 PATH 的 node。
 * ⚠️ 不能用 ELECTRON_RUN_AS_NODE 替代：coli 的 commander 检测到 process.versions.electron 会把
 * argv 按 electron 约定解析，脚本路径被当子命令直接报错；且 flip-fuses 已封死 RunAsNode。
 */
export function nodeCli(): string {
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'node.exe') : '';
  if (bundled && existsSync(bundled)) return bundled;
  return process.execPath.includes('electron') ? 'node' : process.execPath;
}

/** Coli 入口脚本：打包态在 resources/node_modules（asar 外，独立 node 读得了），开发态在仓库 node_modules */
export function coliCliPath(): string {
  const bundled = process.resourcesPath
    ? join(process.resourcesPath, 'node_modules', '@marswave', 'coli', 'distribution', 'source', 'cli.js')
    : '';
  if (bundled && existsSync(bundled)) return bundled;
  const dev = join(app.getAppPath(), 'node_modules', '@marswave', 'coli', 'distribution', 'source', 'cli.js');
  if (existsSync(dev)) return dev;
  throw new Error('未找到 Coli（@marswave/coli），请重新 npm install 或重新安装应用');
}

/**
 * 封面压字字体（OFL 开源可商用）：打包态在 resources/fonts（extraResources），开发态在仓库 assets/fonts。
 * 找不到返回空串，由调用方兜底（ffmpeg drawtext 无 fontfile 时会用 fontconfig 默认字体，效果不可控）。
 */
export function fontFile(key: 'noto-bold' | 'mashanzheng'): string {
  const name = key === 'noto-bold' ? 'NotoSansSC-Bold.otf' : 'MaShanZheng-Regular.ttf';
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'fonts', name) : '';
  if (bundled && existsSync(bundled)) return bundled;
  const dev = join(app.getAppPath(), 'assets', 'fonts', name);
  return existsSync(dev) ? dev : '';
}
