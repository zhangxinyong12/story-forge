// 映卷自用年卡发卡脚本（照 provision-reelbook-server.cjs 的 DB 姿势）：YEARLY 一张，remark 可追溯
// 用法：node scripts/issue-owner-card.cjs
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const ADMIN_REPO = 'D:/person/A-新的私域助手项目/deepseek-来处理/admin';
const PRODUCT_CODE = 'REELBOOK';

function generateCdk() {
  const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `SY-${hex.slice(0, 8)}-${hex.slice(8, 16)}`;
}

(async () => {
  let databaseUrl;
  for (const fileName of ['.env.production', '.env']) {
    const envPath = path.join(ADMIN_REPO, fileName);
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1].startsWith('#')) continue;
      if (m[1] === 'DATABASE_URL' && !databaseUrl) databaseUrl = m[2].replace(/^"(.*)"$/, '$1');
    }
    break;
  }
  if (!databaseUrl) throw new Error('缺少 DATABASE_URL（admin 仓库 .env.production）');
  process.env.DATABASE_URL = databaseUrl;

  const adminRequire = createRequire(path.join(ADMIN_REPO, 'package.json'));
  const { PrismaClient } = adminRequire('@prisma/client');
  const prisma = new PrismaClient();

  const product = await prisma.product.findUniqueOrThrow({ where: { code: PRODUCT_CODE } });
  const row = await prisma.licenseKey.create({
    data: {
      key: generateCdk(),
      projectId: product.projectId,
      productId: product.id,
      status: 'ACTIVE',
      plan: 'YEARLY',
      priceSnapshotCents: 0,
      remark: '映卷作者自用年卡（2026-12-04 常驻自动发布用）',
    },
  });
  console.log('年卡卡密:', row.key);
  await prisma.$disconnect();
})().catch(e => { console.error('发卡失败:', e.message); process.exit(1); });
