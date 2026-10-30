// Seedream 生图（方舟 images/generations）+ 下载
import { writeFile } from 'node:fs/promises';
import type { Settings } from '../../shared/types';

export class ImageError extends Error {}

export async function generateImage(
  settings: Settings, model: string, prompt: string, outputFile: string,
): Promise<void> {
  if (!settings.arkApiKey) throw new ImageError('尚未配置方舟 API Key');
  const resp = await fetch(`${settings.arkBaseUrl}/images/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.arkApiKey}` },
    body: JSON.stringify({
      model, prompt, size: '1440x2560', response_format: 'url', watermark: false,
    }),
    signal: AbortSignal.timeout(300_000),
  });
  const data = await resp.json() as { data?: { url?: string }[]; error?: { message?: string } };
  if (!resp.ok || !data.data?.[0]?.url) {
    const msg = data.error?.message ?? `HTTP ${resp.status}`;
    throw new ImageError(`生图失败：${msg.slice(0, 200)}`);
  }
  const imgUrl = data.data[0].url!;
  const img = await fetch(imgUrl, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(120_000) });
  if (!img.ok) throw new ImageError(`图片下载失败 HTTP ${img.status}`);
  await writeFile(outputFile, Buffer.from(await img.arrayBuffer()));
}
