import {
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  createDecipheriv,
  randomBytes,
  verify,
} from 'node:crypto'
import { request } from 'node:http'

/**
 * 加密授权协议客户端 —— 移植自 douyin-v1（方案 A：复用同一台授权服务器）。
 *
 * 客户端只内置 APP_ID 和平台签名公钥；每次请求生成 X25519 会话公钥，
 * 服务器用临时密钥 AES-GCM 加密响应，再由 Ed25519 平台私钥签名。
 *
 * ⚠️ 以下三样是「服务器侧常量」，映卷接入同一台服务器就必须原样保留，改了即验签失败：
 *   - SECURE_PROTOCOL 'wlh-secure-v1'（响应信封 protocol 字段）
 *   - SESSION_SIGN_CONTEXT 'WLHSESS1'（会话签名载荷前缀）
 *   - AUTH_SIGN_PUBLIC_KEY_B64 默认值（平台级签名公钥，与服务器私钥配对）
 * 映卷自己的只有 APP_ID（需在授权后台注册产品 code 后才可登录，
 * 未注册时服务器返回 reason=server_config）。
 */

export const SECURE_PROTOCOL = 'wlh-secure-v1'
export const APP_ID = process.env.REELBOOK_APP_ID || 'REELBOOK'
export const BACKEND_BASE_URL = (process.env.REELBOOK_BACKEND_URL || 'http://localhost:8000').replace(/\/$/, '')
export const SECURE_PROTOCOL_ENABLED = String(process.env.REELBOOK_SECURE_PROTOCOL || 'true').toLowerCase() !== 'false'

// 这是平台签名公钥，不是秘密；每次轮换服务器签名私钥时同步替换并重新构建客户端。
const configuredPublicKey = process.env.REELBOOK_AUTH_SIGN_PUBLIC_KEY
if (process.env.NODE_ENV === 'production' && SECURE_PROTOCOL_ENABLED && !configuredPublicKey) throw new Error('加密协议客户端生产构建必须设置 REELBOOK_AUTH_SIGN_PUBLIC_KEY')
// ⚠️ 此默认值必须与生产服务器当前签名私钥（/home/siyu-admin/.env.production，keyId=wlh-prod-v1）
// 配对；.env* 文件里的 REELBOOK_AUTH_SIGN_PUBLIC_KEY 覆写它，二者应始终一致。
export const AUTH_SIGN_PUBLIC_KEY_B64 = configuredPublicKey || 'MCowBQYDK2VwAyEA4BmWEiikMrkK0aGBtiH9ts8PZD/FMdlP5n2JulqiIKc='

// ---------------------------------------------------------------------------
// 会话文件签名（反破解加固，随 douyin-v1 2026-10-29 版本移植）。
// 响应信封签名只防「传输中被伪造」；这第二把锁防的是「本地会话文件被工具整体伪造
// + hosts 断掉授权服务器白嫖」：服务器对会话载荷单独签一份，随会话落盘，客户端
// 离线用内置公钥即可验真。伪造有效会话从此需要平台签名私钥。
// 载荷用 | 拼接的规范串（勿改字段顺序，两端必须逐字节一致）。
// ---------------------------------------------------------------------------

const SESSION_SIGN_CONTEXT = 'WLHSESS1'

export type SessionSignaturePayload = {
  cdk: string
  deviceCode: string
  /** epoch ms；null = 永久授权 */
  expiresAt: number | null
  /** 签发时刻 epoch ms（服务器时钟），离线宽限期起算点 */
  issuedAt: number
}

export function canonicalSessionPayload(input: SessionSignaturePayload): string {
  return [SESSION_SIGN_CONTEXT, input.cdk, input.deviceCode, input.expiresAt === null ? 'null' : String(input.expiresAt), String(input.issuedAt)].join('|')
}

/** 用内置平台公钥离线验会话签名；SECURE_PROTOCOL 关闭（dev 直连明文）或任何异常一律视为无效。 */
export function verifySessionSignature(input: SessionSignaturePayload, signatureB64: string): boolean {
  if (!SECURE_PROTOCOL_ENABLED) return false
  try {
    const signer = createPublicKey({ key: Buffer.from(AUTH_SIGN_PUBLIC_KEY_B64, 'base64'), format: 'der', type: 'spki' })
    return verify(null, Buffer.from(canonicalSessionPayload(input), 'utf8'), signer, Buffer.from(signatureB64, 'base64'))
  } catch {
    return false
  }
}

type SecureEnvelope = {
  protocol: string
  appId: string
  device: string
  nonce: string
  method: string
  path: string
  status: number
  keyId: string
  serverPublicKey: string
  salt: string
  iv: string
  ciphertext: string
  sigTs: string
  signature: string
}

export type RequestMeta = {
  appId: string
  device: string
  nonce: string
  clientPublicKey: string
}

type RequestOptions = {
  body?: Record<string, unknown>
  query?: Record<string, string | undefined>
  device: string
  timeoutMs?: number
}

let clientKeyPair: ReturnType<typeof generateKeyPairSync> | null = null

function getClientKeyPair() {
  if (!clientKeyPair) clientKeyPair = generateKeyPairSync('x25519')
  return clientKeyPair
}

export function createRequestMeta(device: string): RequestMeta {
  const pair = getClientKeyPair()
  return {
    appId: APP_ID,
    device,
    nonce: randomBytes(16).toString('hex'),
    clientPublicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
  }
}

function deriveResponseKey(sharedSecret: Buffer, salt: Buffer, appId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', sharedSecret, salt, Buffer.from(`${SECURE_PROTOCOL}|${appId}`, 'utf8'), 32))
}

function canonicalEnvelope(envelope: Omit<SecureEnvelope, 'signature'>): string {
  return [
    envelope.protocol,
    envelope.appId,
    envelope.device,
    envelope.nonce,
    envelope.method,
    envelope.path,
    envelope.status,
    envelope.keyId,
    envelope.serverPublicKey,
    envelope.salt,
    envelope.iv,
    envelope.ciphertext,
    envelope.sigTs,
  ].join('|')
}

function decryptEnvelope<T>(value: unknown, context: { method: string; path: string; status: number; meta: RequestMeta }): T {
  const envelope = value as Partial<SecureEnvelope> | null
  if (!envelope || envelope.protocol !== SECURE_PROTOCOL || envelope.appId !== context.meta.appId || envelope.device !== context.meta.device || envelope.nonce !== context.meta.nonce) {
    throw new Error('授权服务响应协议无效')
  }
  if (envelope.method !== context.method || envelope.path !== context.path || envelope.status !== context.status) {
    throw new Error('授权服务响应上下文不匹配')
  }
  const sigTs = String(envelope.sigTs || '')
  const sigTsNumber = Number(sigTs)
  if (!Number.isFinite(sigTsNumber) || Math.abs(Date.now() / 1000 - sigTsNumber) > 300) {
    throw new Error('授权服务响应已过期')
  }
  const unsigned = envelope as Omit<SecureEnvelope, 'signature'>
  const signer = createPublicKey({ key: Buffer.from(AUTH_SIGN_PUBLIC_KEY_B64, 'base64'), format: 'der', type: 'spki' })
  if (!verify(null, Buffer.from(canonicalEnvelope(unsigned), 'utf8'), signer, Buffer.from(String(envelope.signature || ''), 'base64'))) {
    throw new Error('授权服务响应签名无效')
  }
  const clientPrivateKey = getClientKeyPair().privateKey
  const serverPublicKey = createPublicKey({ key: Buffer.from(String(envelope.serverPublicKey), 'base64'), format: 'der', type: 'spki' })
  const sharedSecret = diffieHellman({ privateKey: clientPrivateKey, publicKey: serverPublicKey })
  const decipher = createDecipheriv('aes-256-gcm', deriveResponseKey(sharedSecret, Buffer.from(String(envelope.salt), 'base64'), context.meta.appId), Buffer.from(String(envelope.iv), 'base64'))
  const ciphertext = Buffer.from(String(envelope.ciphertext), 'base64')
  if (ciphertext.length < 17) throw new Error('授权服务响应密文无效')
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16))
  const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]).toString('utf8')
  return JSON.parse(plaintext) as T
}

function humanizeNetworkError(message: string) {
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT/.test(message)) return '无法连接授权服务，请检查网络'
  return message
}

export function requestSecureJson<T = Record<string, unknown>>(
  method: 'GET' | 'POST',
  pathname: string,
  opts: RequestOptions,
): Promise<{ status: number; body: T; raw: string }> {
  return new Promise((resolve, reject) => {
    const meta = SECURE_PROTOCOL_ENABLED ? createRequestMeta(opts.device) : null
    const url = new URL(pathname, BACKEND_BASE_URL)
    for (const [key, value] of Object.entries(opts.query || {})) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value)
    }
    if (method === 'GET') {
      url.searchParams.set('appId', APP_ID)
      if (!url.searchParams.get('device')) url.searchParams.set('device', opts.device)
      if (meta) {
        url.searchParams.set('device', meta.device)
        url.searchParams.set('nonce', meta.nonce)
        url.searchParams.set('clientPublicKey', meta.clientPublicKey)
      }
    }
    const body = method === 'POST'
      ? JSON.stringify(meta ? { ...(opts.body || {}), ...meta } : { ...(opts.body || {}), appId: APP_ID, device: opts.device })
      : null
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (body) {
      headers['Content-Type'] = 'application/json; charset=utf-8'
      headers['Content-Length'] = String(Buffer.byteLength(body))
    }
    const backendRequest = request(url, { method, timeout: opts.timeoutMs ?? 8000, headers }, (response) => {
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { raw += chunk })
      response.on('end', () => {
        const status = response.statusCode ?? 0
        try {
          const parsed = JSON.parse(raw) as unknown
          const responseMeta = meta
            ? method === 'GET'
              ? meta
              : { ...meta, device: String(opts.body?.deviceCode || meta.device) }
            : null
          const bodyValue = responseMeta
            ? decryptEnvelope<T>(parsed, { method, path: pathname, status, meta: responseMeta })
            : parsed as T
          resolve({ status, body: bodyValue, raw })
        } catch (error) {
          reject(error instanceof Error ? error : new Error('授权服务响应解析失败'))
        }
      })
    })
    backendRequest.on('timeout', () => backendRequest.destroy(new Error('授权服务响应超时')))
    backendRequest.on('error', (error) => reject(new Error(humanizeNetworkError(error.message))))
    backendRequest.end(body ?? undefined)
  })
}
