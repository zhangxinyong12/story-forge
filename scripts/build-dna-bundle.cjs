// DNA 构建期加密：assets/dna/** → build/dna.enc（AES-256-GCM + deflate）
// 同时生成 src/main/dnaKey.generated.ts（每次构建随机新钥匙，gitignore、勿提交勿外发）。
// 运行时由 src/main/templates.ts loadDnaBundle() 解密；明文 DNA 绝不进安装包。
// 用法：node scripts/build-dna-bundle.cjs（npm run build 已自动带）
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const DNA_DIR = path.join(ROOT, 'assets', 'dna');
const OUT_ENC = path.join(ROOT, 'build', 'dna.enc');
const OUT_KEY = path.join(ROOT, 'src', 'main', 'dnaKey.generated.ts');
const MAGIC = 'RBDNA1'; // 6 字节魔数；布局 = magic(6) | iv(12) | tag(16) | ciphertext（读取端 templates.ts bundleText 同一套偏移，两端勿单独改）

function walk(dir, base = '') {
  const entries = [];
  for (const name of fs.readdirSync(dir)) {
    const rel = base ? `${base}/${name}` : name;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) entries.push(...walk(full, rel));
    else entries.push({ rel, full });
  }
  return entries;
}

const files = walk(DNA_DIR);
if (files.length === 0) throw new Error(`DNA 目录为空：${DNA_DIR}`);

const payload = {};
let total = 0;
for (const f of files) {
  payload[f.rel.replace(/\\/g, '/')] = fs.readFileSync(f.full, 'utf8');
  total += Buffer.byteLength(payload[f.rel.replace(/\\/g, '/')] || '', 'utf8');
}

const key = crypto.randomBytes(32);
const iv = crypto.randomBytes(12);
const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
const plain = zlib.deflateSync(Buffer.from(JSON.stringify(payload), 'utf8'));
const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
const bundle = Buffer.concat([
  Buffer.from(MAGIC, 'utf8'),
  iv,
  cipher.getAuthTag(),
  ct,
]);
fs.mkdirSync(path.dirname(OUT_ENC), { recursive: true });
fs.writeFileSync(OUT_ENC, bundle);

fs.writeFileSync(OUT_KEY, `// 由 scripts/build-dna-bundle.cjs 自动生成（勿手改勿提交勿外发；每次构建随机新钥匙）
export const DNA_BUNDLE_KEY = '${key.toString('hex')}' as const;
`);

console.log(`[dna] ${files.length} 个文件 / ${(total / 1024).toFixed(0)} KB 明文 → ${path.relative(ROOT, OUT_ENC)} ${(bundle.length / 1024).toFixed(0)} KB（新钥匙已写入 ${path.relative(ROOT, OUT_KEY)}）`);
