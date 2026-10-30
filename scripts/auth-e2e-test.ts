// 授权端到端联调（纯 node，不经 electron）：真实调用生产授权服务器，
// 走与客户端完全一致的加密协议（X25519 会话密钥 + AES-GCM 响应 + Ed25519 验签）。
// 用法：node out/tools/auth-e2e-test.js <CDK>   （先 esbuild bundle，见 package.json 注释）
import { initDeviceFingerprint, getDeviceCode } from '../src/main/auth/deviceFingerprint';
import { requestSecureJson, APP_ID, BACKEND_BASE_URL, verifySessionSignature } from '../src/main/auth/clientProtocol';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { release } from 'node:os';

async function main() {
  const cdk = process.argv[2]?.trim();
  if (!cdk) throw new Error('用法：node auth-e2e-test.js <CDK>');
  await initDeviceFingerprint(mkdtempSync(join(tmpdir(), 'reelbook-auth-test-')));
  const deviceCode = getDeviceCode();
  console.log(`服务器: ${BACKEND_BASE_URL}  APP_ID: ${APP_ID}`);
  console.log(`设备码: ${deviceCode}`);

  // 1) 激活（真实落到服务端：绑设备 + TRIAL 起算）
  const act = await requestSecureJson<Record<string, unknown>>('POST', '/api/activate', {
    body: { key: cdk, deviceCode, appId: APP_ID, appVersion: '0.1.0-e2e', osVersion: `Windows ${release()}` },
  });
  const a = act.body;
  console.log(`\n[activate] HTTP ${act.status}  valid=${a.valid}  reason=${a.reason}`);
  if (!a.valid) throw new Error(`激活失败: ${JSON.stringify(a)}`);
  console.log(`  expiresAt=${a.expiresAt}  activatedAt=${a.activatedAt}`);
  console.log(`  coreKey=${typeof a.coreKey === 'string' && a.coreKey.length === 64 ? `已下发（64 hex ✓）` : String(a.coreKey)}`);
  console.log(`  sessionSig=${typeof a.sessionSig === 'string' && a.sessionSig.length > 0 ? `已下发（${a.sessionSig.length} 字符）` : '未下发'}`);

  // 2) 会话签名离线验真（客户端内置公钥，不经网络）
  if (typeof a.sessionSig === 'string' && typeof a.issuedAt === 'number') {
    const expiresMs = a.expiresAt ? Date.parse(String(a.expiresAt)) : null;
    const ok = verifySessionSignature(
      { cdk, deviceCode, expiresAt: expiresMs, issuedAt: a.issuedAt },
      a.sessionSig as string,
    );
    console.log(`  会话签名离线验签: ${ok ? '✓ 通过' : '✗ 失败'}`);
    if (!ok) throw new Error('sessionSig 验签失败');
  }

  // 3) 心跳（只读复验，同一条加密信封链路）；device 必须与 opts 顶层一致（backendClient.httpRequest 会自动带）
  const hb = await requestSecureJson<Record<string, unknown>>('GET', '/api/verify', {
    query: { key: cdk, device: deviceCode },
    device: deviceCode,
  });
  console.log(`\n[verify] HTTP ${hb.status}  valid=${hb.body.valid}  reason=${hb.body.reason}`);
  if (!hb.body.valid) throw new Error('心跳校验失败');

  console.log('\n端到端联调 OK：激活/绑设备/加密信封/平台验签/会话签名/心跳 全链路通过');
}

main().catch((e) => { console.error('E2E FAIL:', e.message); process.exit(1); });
