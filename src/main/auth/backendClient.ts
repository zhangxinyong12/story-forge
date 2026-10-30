import { app } from 'electron'
import { release } from 'node:os'
import { getDeviceCode, legacyDeviceCode } from './deviceFingerprint'
import { APP_ID, requestSecureJson } from './clientProtocol'

/**
 * 授权客户端 —— 移植自 douyin-v1，对接同一台授权服务器（Next.js 管理后台）。
 *
 * 接口：
 *   POST /api/activate  { key, deviceCode, appId, … }   —— 登录（激活/顶号 + 校验）
 *   GET  /api/verify?key=&device=&appId=…               —— 心跳（只读校验）
 *
 * 相比 douyin-v1 裁掉：引擎桥 activateCdk/verifyCdk、版本更新/系统通知/更新日志、
 * OSS 直链下载——映卷暂无这些功能，需要时再从源项目回植。
 */

export type BackendHealth = {
  connected: boolean
  latencyMs: number | null
  message: string
  checkedAt: string
}

type AuthReason =
  | 'activated'
  | 'taken_over'
  | 'ok'
  | 'not_found'
  | 'disabled'
  | 'voided'
  | 'expired'
  | 'device_mismatch'
  | 'wrong_product'
  | 'server_config'
  | 'bad_request'
  | 'server_error'

type BackendResponse = {
  valid?: boolean
  reason?: AuthReason | string
  status?: string
  key?: string
  expiresAt?: string | null
  activatedAt?: string | null
  msg?: string
  product?: { id?: string; name?: string; code?: string }
  /** 会话载荷的 Ed25519 签名（反破解加固，服务端随 activate/verify 下发） */
  sessionSig?: string
  /** 签发时刻 epoch ms；缺省 = 旧服务器，会话不享受离线宽限 */
  issuedAt?: number
}

export type AuthState = {
  authenticated: boolean
  cdkMasked: string
  expiresAt: string | null
  deviceCode: string
  message: string
}

type Session = {
  cdk: string
  expiresAt: number | null // epoch ms；null = 永久授权
  /** 保存会话时的设备码。用于区分「同一台机器指纹算法升级」与「会话被拷到别的电脑」。 */
  deviceCode?: string
  /**
   * 服务器对会话载荷的 Ed25519 签名（反破解加固）。
   * 当前拍板「服务器不会宕机，不做离线宽限」：启动一律联网复验，签名当前
   * 不参与放行判定，仅随会话捕获/落盘休眠备用——将来若要恢复离线宽限，服务端
   * 发签名即可，客户端零改动。
   */
  sessionSig?: string
  /** 签名签发时刻 epoch ms（服务器时钟）。同上，休眠字段。 */
  issuedAt?: number
}

let activeSession: Session | null = null

/**
 * 本地会话存储（由主进程注入，落在 userData 目录）；不注入则保持纯内存会话。
 * 作用：登录后把卡密记在本地磁盘，下次启动自动恢复并到后台校验，免去重复输入。
 */
export type SessionStore = {
  loadSession: () => Session | null
  saveSession: (session: Session) => void
  clearSession: () => void
}

let sessionStore: SessionStore | null = null

export function setSessionStore(store: SessionStore | null) {
  sessionStore = store
}

const REASON_MESSAGES: Record<string, string> = {
  not_found: '卡密不存在',
  disabled: '卡密已禁用',
  voided: '卡密已作废',
  expired: '卡密已过期',
  device_mismatch: '设备不匹配，该卡密已绑定其它设备',
  wrong_product: '卡密不属于当前客户端项目',
  server_config: '授权服务尚未完成该项目配置（服务端需注册产品 REELBOOK）',
  bad_request: '请求参数缺失',
  server_error: '授权服务异常，请稍后重试',
}

function messageForReason(reason: string | undefined, fallback: string) {
  if (!reason) return fallback
  return REASON_MESSAGES[reason] ?? fallback
}

type RequestResult<T> = { status: number; body: T; raw: string }

function httpRequest<T = BackendResponse>(
  method: 'GET' | 'POST',
  pathname: string,
  opts: { body?: Record<string, unknown>; query?: Record<string, string | undefined>; timeoutMs?: number; device?: string } = {},
): Promise<RequestResult<T>> {
  return requestSecureJson<T>(method, pathname, {
    body: opts.body,
    query: opts.query,
    device: opts.device || String(opts.body?.deviceCode || opts.query?.device || getDeviceCode()),
    timeoutMs: opts.timeoutMs,
  })
}

function maskCdk(cdk: string) {
  if (cdk.length <= 6) return `${cdk.slice(0, 2)}••••`
  return `${cdk.slice(0, 4)}••••${cdk.slice(-4)}`
}

function currentAuthState(message = '授权有效'): AuthState {
  if (!activeSession) {
    return { authenticated: false, cdkMasked: '', expiresAt: null, deviceCode: getDeviceCode(), message }
  }
  return {
    authenticated: true,
    cdkMasked: maskCdk(activeSession.cdk),
    expiresAt: activeSession.expiresAt ? new Date(activeSession.expiresAt).toISOString() : null,
    deviceCode: getDeviceCode(),
    message,
  }
}

function parseExpiresAt(value: string | null | undefined): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

export async function checkBackendHealth(): Promise<BackendHealth> {
  const startedAt = Date.now()
  // 用一次极轻量的 /api/verify 探活：sentinel key 必然 not_found（HTTP 200）。
  // 服务端在 key 不存在时不会校验签名，因此无需带 sign 即可判断服务是否在线。
  try {
    const result = await httpRequest('GET', '/api/verify', {
      query: { key: '__reelbook_health__' },
      device: 'health',
      timeoutMs: 3000,
    })
    const connected = result.status > 0 && result.status < 500 && result.body !== null
    const message =
      result.body?.msg ||
      (connected ? '授权服务已连接' : `授权服务返回 ${result.status || '异常'}`)
    return {
      connected,
      latencyMs: Date.now() - startedAt,
      message,
      checkedAt: new Date().toISOString(),
    }
  } catch (error) {
    return {
      connected: false,
      latencyMs: null,
      message: error instanceof Error ? error.message : '未连接授权服务',
      checkedAt: new Date().toISOString(),
    }
  }
}

export async function login(cdkInput: string): Promise<AuthState> {
  const cdk = cdkInput.trim()
  if (!cdk) throw new Error('请输入授权卡密')

  const result = await httpRequest('POST', '/api/activate', {
    body: {
      key: cdk,
      deviceCode: getDeviceCode(),
      appId: APP_ID,
      appVersion: app.getVersion(),
      osVersion: `Windows ${release()}`,
    },
  })

  const data = result.body || {}
  if (result.status >= 400 || !data.valid) {
    throw new Error(data.msg || messageForReason(data.reason as string | undefined, '授权失败'))
  }

  activeSession = {
    cdk,
    expiresAt: parseExpiresAt(data.expiresAt),
    deviceCode: getDeviceCode(),
    sessionSig: data.sessionSig,
    issuedAt: data.issuedAt,
  }
  sessionStore?.saveSession(activeSession) // 记住卡密：下次启动自动校验登录

  const greeting =
    data.reason === 'activated'
      ? '授权激活成功'
      : data.reason === 'taken_over'
        ? '已顶号激活'
        : '授权成功'
  return currentAuthState(greeting)
}

export async function heartbeat(opts: { requireOnline?: boolean } = {}): Promise<AuthState> {
  if (!activeSession) return currentAuthState('尚未授权')

  const { cdk } = activeSession
  let result: RequestResult<BackendResponse>
  try {
    result = await httpRequest('GET', '/api/verify', {
      query: { key: cdk, device: getDeviceCode() },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : '心跳请求失败'
    if (opts.requireOnline) {
      // 反破解加固：restoreSession 对所有会话强制要求本次启动联网复验成功；
      // 断网不再放行——「网络失败保留会话」的旧口子正是激活工具「本地伪造会话 + hosts 断
      // 授权服务器」的突破口。activeSession 故意保留，restoreSession 据此区分「联网校验
      // 失败」（会话文件保留，下次启动重试）与「服务器明确拒绝」（清除）；返回态手工置为
      // 未授权——不能走 currentAuthState（activeSession 还在会算成已授权）。
      return {
        authenticated: false,
        cdkMasked: '',
        expiresAt: null,
        deviceCode: getDeviceCode(),
        message: `${message}；本次启动需要联网校验授权，请检查网络后重试`,
      }
    }
    // 远程后端的网络抖动不应直接踢人；保留会话，仅提示。
    return currentAuthState(message)
  }

  const data = result.body || {}
  if (result.status >= 400 || !data.valid) {
    activeSession = null
    return currentAuthState(messageForReason(data.reason as string | undefined, '授权已失效'))
  }

  const refreshedExpiry = parseExpiresAt(data.expiresAt)
  if (refreshedExpiry !== null) {
    activeSession.expiresAt = refreshedExpiry
  }
  const refreshedSig =
    typeof data.sessionSig === 'string' && data.sessionSig !== '' && typeof data.issuedAt === 'number' && Number.isFinite(data.issuedAt)
  if (refreshedSig) {
    activeSession.sessionSig = data.sessionSig
    activeSession.issuedAt = data.issuedAt
  }
  if (refreshedExpiry !== null || refreshedSig) {
    // 到期时间回写磁盘：渲染层的秒级本地倒计时踢出以这份时间为唯一依据，
    // 后台给卡密加时间/改期后，必须让本会话与重启后的下一次启动都按新时间计算。
    sessionStore?.saveSession(activeSession)
  }
  return currentAuthState('授权有效')
}

// 本地到期踢出专用文案。与服务器确认的「卡密已过期」刻意区分：
// 本地文案 = 客户端按服务器下发的 expiresAt 到点即踢（不等心跳确认）；
// 「卡密已过期」= 服务器 /api/verify 明确返回 expired（例如后台提前改短了有效期，本地倒计时还没走完）。
export const LOCAL_EXPIRY_MESSAGE = '会员已到期，请更换授权卡密'

/**
 * 本地到点踢出：渲染层按 expiresAt 秒级倒计时，到点调用本函数清除会话并切回登录页。
 * ⚠️ 到期判断以本地时钟对 expiresAt 为准、不依赖网络——就算断网，到点也必须踢；
 * 心跳兜底的只是本地倒计时覆盖不到的服务器侧变更（后台提前禁用/作废/顶号）。
 */
export function expireSession(): AuthState {
  if (activeSession) {
    activeSession = null
    sessionStore?.clearSession()
  }
  return currentAuthState(LOCAL_EXPIRY_MESSAGE)
}

/**
 * 启动恢复：从本地磁盘读取上次登录的卡密，并立即向后台校验一次。
 * - 校验通过 → 直接进入工作台，并刷新磁盘上的到期时间
 * - 业务失效（禁用/作废/过期/设备不符）→ 清除本地记录，回到登录页
 */
export async function restoreSession(): Promise<AuthState> {
  if (!sessionStore) return getAuthState()
  const saved = sessionStore.loadSession()
  if (!saved) return getAuthState()

  if (saved.expiresAt !== null && saved.expiresAt <= Date.now()) {
    sessionStore.clearSession()
    // 本地存的有效期已过（应用关闭期间到期）：直接落在登录页并说明原因，不需要为此打扰服务器。
    return currentAuthState(LOCAL_EXPIRY_MESSAGE)
  }

  activeSession = saved
  // 本地设备绑定检查：换机拷贝的会话文件直接拒并清除，不必等服务器裁决。
  // 旧算法码（legacyDeviceCode）豁免——那是「指纹算法升级静默迁移」通道的合法形态；
  // 设备指纹在 app.whenReady 里先于任何授权请求 await 就绪，此处不会拿到回退值。
  if (saved.deviceCode && saved.deviceCode !== getDeviceCode() && saved.deviceCode !== legacyDeviceCode()) {
    activeSession = null
    sessionStore.clearSession()
    return { ...getAuthState(), message: messageForReason('device_mismatch', '设备不匹配') }
  }

  // 反破解加固（拍板「服务器不会宕机，不做离线宽限」）：所有会话启动必须
  // 联网复验成功才能进入（requireOnline）。此前「网络失败一律保留会话放行」正是激活
  // 工具「本地伪造会话 + hosts 断授权服务器」的突破口。
  const state = await heartbeat({ requireOnline: true })
  if (state.authenticated && activeSession) {
    sessionStore.saveSession(activeSession)
    return state
  }
  if (activeSession) {
    // 联网校验失败（非服务器拒绝）：本地会话文件故意保留，网络恢复后下次启动自动复验；
    // 若这份会话是被工具伪造的，真服务器迟早明确拒绝并清掉它。不让一次网络抖动抹掉
    // 老用户的记住卡密。
    const keptMessage = state.message
    activeSession = null
    return currentAuthState(keptMessage)
  }

  // ⚠️ 设备指纹算法升级的一次性静默迁移通道。判据：本地会话里存的设备码 = 本机旧算法码
  // （或旧版会话根本没有码），说明是同一台物理机只是换了算法——用本地已存的卡密静默重激活
  // 一次，服务端按顶号语义换绑到新码，老客户全程无感、不用重输卡密。
  // 🚫 绝不能放宽成「设备不符就自动激活」：会话文件被拷到第二台电脑时，两台机器会
  // 各自自动顶号、无限打乒乓互踢下线。只有这条「旧码=本机旧码」的通道放行。
  const savedCode = saved.deviceCode
  const migrationEligible = !savedCode || savedCode === legacyDeviceCode()
  const currentCode = getDeviceCode()
  if (migrationEligible && currentCode !== savedCode) {
    try {
      const result = await httpRequest('POST', '/api/activate', {
        body: { key: saved.cdk, deviceCode: currentCode, appId: APP_ID, appVersion: app.getVersion(), osVersion: `Windows ${release()}` },
      })
      const data = result.body || {}
      if (result.status < 400 && data.valid) {
        activeSession = { cdk: saved.cdk, expiresAt: parseExpiresAt(data.expiresAt), deviceCode: currentCode }
        sessionStore.saveSession(activeSession)
        return currentAuthState('授权有效')
      }
    } catch { /* 迁移失败走下方统一清除 */ }
  }

  sessionStore.clearSession()
  // 启动校验被服务器拒绝（过期/禁用/作废/设备不符）时，把 heartbeat 带回的原因原样带到登录页横幅。
  return { ...getAuthState(), message: state.message }
}

export async function logout(): Promise<AuthState> {
  // 管理后台没有面向客户端的登出接口；本地清除会话即可。
  activeSession = null
  sessionStore?.clearSession() // 退出登录同时删除本地保存的卡密
  return currentAuthState('已安全退出')
}

export function getAuthState(): AuthState {
  if (activeSession && activeSession.expiresAt !== null && activeSession.expiresAt <= Date.now()) {
    activeSession = null
    // 正常路径由渲染层本地倒计时先到点踢出（见 expireSession）；走到这里说明窗口刷新等
    // 场景绕过了倒计时，同样给出到期原因而非「尚未授权」。
    return currentAuthState(LOCAL_EXPIRY_MESSAGE)
  }
  return currentAuthState(activeSession ? '授权有效' : '尚未授权')
}
