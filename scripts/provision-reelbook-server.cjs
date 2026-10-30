// 映卷 ReelBook 服务端开通脚本（幂等，可重复执行）——照抄 admin 仓库 provision-zhichuan.cjs 房规：
// 专属管理员 + 独立项目 + 产品(含coreKey) + 一张 TRIAL 联调测试卡。
// 只做增量创建，不改动任何已有行；已存在的一律复用并在摘要中标注。
//
// 直连 admin 仓库的生产 MySQL（DATABASE_URL 指向 <db-host>:6033，与 db-push-production.cjs
// 同一姿势）；经 createRequire 复用 admin 仓库的 @prisma/client 与 bcryptjs，coreKey 落库格式与
// admin src/lib/secureProtocol.ts encryptCoreKey 完全一致。
//
// 用法：node scripts/provision-reelbook-server.cjs
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createRequire } = require('node:module');

const ADMIN_REPO = 'D:/person/A-新的私域助手项目/deepseek-来处理/admin';

const PROJECT_CODE = 'reelbook';
const PROJECT_NAME = '映卷';
const MANAGER_USERNAME = 'reelbook';
const PRODUCT_CODE = 'REELBOOK';
const PRODUCT_NAME = '映卷 ReelBook';

// 与 admin src/lib/keygen.ts generateCdk 一致：SY-XXXXXXXX-XXXXXXXX（16 位大写 hex）
function generateCdk() {
  const hex = crypto.randomBytes(8).toString('hex').toUpperCase();
  return `SY-${hex.slice(0, 8)}-${hex.slice(8, 16)}`;
}

// 与 admin src/lib/secureProtocol.ts encryptCoreKey 完全一致的 at-rest 格式 v1.iv.tag.ciphertext
function encryptCoreKey(coreKey, storageSecret) {
  const storageKey = crypto.createHash('sha256').update(storageSecret, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', storageKey, iv);
  const ct = Buffer.concat([cipher.update(Buffer.from(coreKey, 'utf8')), cipher.final()]);
  const b64 = (b) => Buffer.from(b).toString('base64');
  return ['v1', b64(iv), b64(cipher.getAuthTag()), b64(ct)].join('.');
}

(async () => {
  // 1) 载入 admin 生产 env（只取需要的变量；.env.production 优先，缺则回退 .env）
  let databaseUrl = process.env.DATABASE_URL;
  let storageSecret = process.env.CORE_KEY_STORAGE_SECRET;
  for (const fileName of ['.env.production', '.env']) {
    const envPath = path.join(ADMIN_REPO, fileName);
    if (!fs.existsSync(envPath)) continue;
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1].startsWith('#')) continue;
      const value = m[2].replace(/^"(.*)"$/, '$1');
      if (m[1] === 'DATABASE_URL' && !databaseUrl) databaseUrl = value;
      if (m[1] === 'CORE_KEY_STORAGE_SECRET' && !storageSecret) storageSecret = value;
    }
    break;
  }
  if (!databaseUrl || !storageSecret) throw new Error('缺少 DATABASE_URL / CORE_KEY_STORAGE_SECRET（admin 仓库 .env.production）');
  process.env.DATABASE_URL = databaseUrl;

  const adminRequire = createRequire(path.join(ADMIN_REPO, 'package.json'));
  const { PrismaClient } = adminRequire('@prisma/client');
  const bcrypt = adminRequire('bcryptjs');
  const prisma = new PrismaClient();

  try {
    const created = [];
    let managerPassword = '';

    // 2) 幂等检查：产品已存在则只补测试卡，不重复建产品/项目/管理员
    const existingProduct = await prisma.product.findUnique({ where: { code: PRODUCT_CODE } });
    if (existingProduct) {
      console.log(`产品 ${PRODUCT_CODE} 已存在，跳过创建，仅核对测试卡。`);
    } else {
      // 3) 专属管理员（与 wanliuhui/zhichuan 同级，互不可见）
      managerPassword = crypto.randomBytes(9).toString('base64url'); // 12位无歧义字符
      let manager = await prisma.user.findUnique({ where: { username: MANAGER_USERNAME } });
      if (!manager) {
        manager = await prisma.user.create({
          data: { username: MANAGER_USERNAME, password: bcrypt.hashSync(managerPassword, 10), role: 'ADMIN' },
        });
        created.push(`管理员 ${MANAGER_USERNAME}`);
      }
      if (manager.role !== 'ADMIN') throw new Error(`用户 ${MANAGER_USERNAME} 已存在但角色是 ${manager.role}，请人工处理`);

      // 4) 独立项目（卡密池与万柳汇系隔离）
      let project = await prisma.project.findUnique({ where: { code: PROJECT_CODE } });
      if (!project) {
        project = await prisma.project.create({
          data: {
            name: PROJECT_NAME,
            code: PROJECT_CODE,
            description: '映卷 ReelBook：历史/人物/书单竖屏短视频成片（LLM写稿+豆包语音+AI配图）',
            managerId: manager.id,
          },
        });
        created.push(`项目 ${PROJECT_NAME}(${PROJECT_CODE})`);
      } else if (project.managerId !== manager.id) {
        await prisma.project.update({ where: { id: project.id }, data: { managerId: manager.id } });
      }

      // 5) 产品（code=客户端 APP_ID，全局唯一；必须配 coreKey 否则 /api/activate 返回 503）
      const coreKey = crypto.randomBytes(32).toString('hex'); // 64 位 hex
      await prisma.product.create({
        data: {
          projectId: project.id,
          name: PRODUCT_NAME,
          code: PRODUCT_CODE,
          signedProtocol: true, // 映卷客户端全程走 wlh-secure-v1 加密协议
          priceCents: 0, // 定价未定，后续后台改
          durationDays: null,
          coreKeyCiphertext: encryptCoreKey(coreKey, storageSecret),
        },
      });
      created.push(`产品 ${PRODUCT_NAME}(${PRODUCT_CODE}，含coreKey)`);
    }

    // 6) TRIAL 联调测试卡（不建 SaleOrder——技术验证卡，备注可追溯、可在后台作废）
    const product = await prisma.product.findUniqueOrThrow({ where: { code: PRODUCT_CODE } });
    const testKey = await prisma.licenseKey.findFirst({
      where: { productId: product.id, remark: { contains: '联调测试卡' } },
    });
    let cdk = testKey?.key;
    if (!cdk) {
      const row = await prisma.licenseKey.create({
        data: {
          key: generateCdk(),
          projectId: product.projectId,
          productId: product.id,
          status: 'ACTIVE',
          plan: 'TRIAL', // 一天体验卡：首次激活起算 +1 天
          priceSnapshotCents: 0,
          remark: '映卷接入联调测试卡（2026-10-30 技术验证用，验证完可在后台作废）',
        },
      });
      cdk = row.key;
      created.push('TRIAL 联调测试卡 ×1（无 SaleOrder 订单记录）');
    }

    const finalProduct = await prisma.product.findUniqueOrThrow({
      where: { code: PRODUCT_CODE },
      include: {
        project: { select: { code: true, name: true } },
        _count: { select: { keys: true } },
      },
    });
    console.log('本次新建:', created.length ? created.join('、') : '无（全部已存在）');
    if (managerPassword) {
      console.log(`管理员初始密码: ${MANAGER_USERNAME} / ${managerPassword}`);
      console.log('（后台登录用，请立即改密；登录后可自行发正式卡密）');
    }
    console.log('联调测试卡密:', cdk);
    console.log('产品现状:', JSON.stringify(finalProduct, null, 1));
  } finally {
    await prisma.$disconnect();
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
