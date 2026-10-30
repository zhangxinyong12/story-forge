// TTS 冒烟测试（Node CLI，直接测协议移植）：node dist/tools/smoke-tts.js [输出.mp3] [文本]
// 从环境变量读 DOUBAO_TTS_API_KEY；用「知性灿灿 2.0」合成一小段并校验
import { synthesize, validateAudio } from '../main/pipeline/tts';

async function main(): Promise<void> {
  const out = process.argv[2] ?? 'smoke_tts.mp3';
  const text = process.argv[3] ?? '三十年前的东京，和今天的写字楼一样灯火通明。';
  const key = process.env.DOUBAO_TTS_API_KEY ?? process.env.VOLC_TTS_API_KEY ?? '';
  if (!key) { console.error('SMOKE FAIL: 缺少 DOUBAO_TTS_API_KEY / VOLC_TTS_API_KEY'); process.exit(1); }
  try {
    const r = await synthesize({
      text, apiKey: key,
      profile: { speaker: 'zh_female_cancan_uranus_bigtts', resourceId: 'seed-tts-2.0' },
      output: out,
    });
    const { duration } = validateAudio(out);
    console.log(`SMOKE OK ${r.bytes} bytes, ${duration.toFixed(2)}s -> ${out}`);
  } catch (e) {
    console.error('SMOKE FAIL', (e as Error).message);
    process.exit(1);
  }
}
void main();
