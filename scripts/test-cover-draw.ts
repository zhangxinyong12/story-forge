// 封面压字测试（无 Electron / 零计费）：ffmpeg lavfi 出测试底图 → 4 模板各压一张样图
// 用法：npx esbuild scripts/test-cover-draw.ts --bundle --platform=node --format=cjs --outfile=build/test-cover-draw.cjs && node build/test-cover-draw.cjs
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drawCoverImage } from '../src/main/pipeline/coverDraw';
import { COVER_TEMPLATES } from '../src/main/coverTemplates';

const dir = join(tmpdir(), 'reelbook-cover-test');
mkdirSync(dir, { recursive: true });

// 测试底图：宣纸色渐变（模拟水墨底，1440×2560 与生图同尺寸）
const bg = join(dir, 'bg.png');
execFileSync('ffmpeg', ['-y', '-v', 'error',
  '-f', 'lavfi', '-i', 'gradients=s=1440x2560:c0=0xF2EAD8:c1=0xCBC0A0',
  '-frames:v', '1', bg]);
console.log('底图：', bg);

const fontsRoot = join(__dirname, '..', 'assets', 'fonts');
const cases: { id: string; title: string; subtitle: string }[] = [
  { id: 'ink-gold', title: '人这辈子有四样东西', subtitle: '你攥得再紧也留不住' },
  { id: 'ink-shu', title: '心宽一寸\n身安一丈', subtitle: '十句话教你把心放宽' },
  { id: 'festive', title: '人过中年有四笔账', subtitle: '你不认也得认' },
  { id: 'cinema', title: '王阳明被贬龙场那三年', subtitle: '想明白了日子就好过' },
];

for (const c of cases) {
  const tpl = COVER_TEMPLATES.find(t => t.id === c.id)!;
  const fontPath = join(fontsRoot, tpl.font === 'noto-bold' ? 'NotoSansSC-Bold.otf' : 'MaShanZheng-Regular.ttf');
  const out = drawCoverImage({
    ffmpegBin: 'ffmpeg', dir,
    spec: { templateId: c.id, title: c.title, subtitle: c.subtitle, bgMode: 'ai' },
    template: tpl, fontPath, bgName: 'bg.png',
    outputFile: `cover-${c.id}.png`,
  });
  console.log('OK', out);
}
