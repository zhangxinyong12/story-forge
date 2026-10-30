import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { arch, hostname, platform } from 'node:os'

const execFileAsync = promisify(execFile)

/**
 * 硬件绑定设备指纹 —— 原样移植自 douyin-v1（2026-09-05 拍板版）。
 *
 * 绑定两样普通用户改不动的硬件/系统级标识：
 *   - MachineGuid：装系统时生成的注册表 ID（改电脑名不变，仅纯净重装系统才重置）；
 *   - 主板 UUID：BIOS/固件里烧死的 SMBIOS UUID（重装系统不变）。
 * 合成规则：sha256("wlh-hardware-v2|MachineGuid|主板UUID") 前 24 位十六进制。
 * ⚠️ FINGERPRINT_SCHEME 字符串虽带 wlh 前缀，但只是客户端本地哈希盐值，
 * 服务器不解析它——保持与 douyin-v1 一致以便共用同一套排查经验，勿改名。
 *
 * 缓存策略：主板 UUID 要走 PowerShell CIM 查询（冷启动约 0.5~2 秒），落盘 userData 缓存；
 * 每次启动仍实时读 MachineGuid（reg query 约几十毫秒）校验缓存——MachineGuid 对不上
 * （重装系统）就重新全量计算，缓存永远不会"骗过"硬件变化。
 *
 * 兜底链：非 Windows / 读取全部失败 → 回退旧主机名哈希（保证 dev 与冒烟脚本行为不变）。
 */

const FINGERPRINT_SCHEME = 'wlh-hardware-v2'
const CODE_LENGTH = 24

/** 旧版算法：仅作迁移比对与最终兜底，绝不再作为新激活的绑定码。 */
export function legacyDeviceCode(): string {
  return createHash('sha256')
    .update(`${hostname()}|${platform()}|${arch()}`)
    .digest('hex')
    .slice(0, CODE_LENGTH)
}

async function readMachineGuid(): Promise<string> {
  if (process.platform !== 'win32') return ''
  try {
    const { stdout } = await execFileAsync(
      'reg',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { timeout: 5_000, windowsHide: true },
    )
    const line = stdout.split(/\r?\n/).find((row) => row.includes('MachineGuid'))
    const value = line?.split('REG_SZ')[1]?.trim()
    return value && /^[0-9a-f-]{8,}$/i.test(value) ? value : ''
  } catch {
    return ''
  }
}

async function readBoardUuid(): Promise<string> {
  if (process.platform !== 'win32') return ''
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        '(Get-CimInstance -ClassName Win32_ComputerSystemProduct -Property UUID).UUID',
      ],
      { timeout: 10_000, windowsHide: true },
    )
    return String(stdout || '').trim()
  } catch {
    return ''
  }
}

/** 主板 UUID 占位值甄别：组装机固件常见 "To be filled by O.E.M." / 全零 / 空串，一律视为拿不到。 */
function isUsableBoardUuid(raw: string): boolean {
  const value = raw.trim()
  if (!value) return false
  if (/^0+(-0+)+$|^0+$/.test(value)) return false
  if (/to be filled|default string|^none$|^n\/?a$|system serial/i.test(value)) return false
  return /^[0-9a-f-]{8,}$/i.test(value)
}

function composeCode(machineGuid: string, boardUuid: string): string {
  return createHash('sha256')
    .update(`${FINGERPRINT_SCHEME}|${machineGuid}|${boardUuid}`)
    .digest('hex')
    .slice(0, CODE_LENGTH)
}

type FingerprintCache = {
  v: number
  machineGuid: string
  boardUuid: string
  code: string
  savedAt: string
}

function readCache(cacheDir: string): FingerprintCache | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(cacheDir, 'device-fingerprint.json'), 'utf8')) as FingerprintCache
    return parsed?.v === 1 && typeof parsed.code === 'string' && /^[0-9a-f]{24}$/.test(parsed.code) ? parsed : null
  } catch {
    return null
  }
}

function writeCache(cacheDir: string, cache: FingerprintCache): void {
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(path.join(cacheDir, 'device-fingerprint.json'), `${JSON.stringify(cache, null, 2)}\n`, 'utf8')
  } catch {
    // 缓存只是加速：写失败不影响本次指纹，下次启动重算即可
  }
}

let initialized: Promise<string> | null = null
let resolvedCode = ''

/**
 * 启动时初始化一次（必须在任何授权请求之前 await 完成）。
 * 幂等：重复调用复用同一结果。resolve 后 getDeviceCode() 才返回硬件码。
 */
export function initDeviceFingerprint(cacheDir: string): Promise<string> {
  if (initialized) return initialized
  initialized = (async () => {
    const machineGuid = await readMachineGuid()
    if (!machineGuid) {
      // 非 Windows 或 reg 不可读（理论上仅开发环境）：回退旧口径，保证不阻塞启动
      resolvedCode = legacyDeviceCode()
      return resolvedCode
    }
    // 缓存快速路径：MachineGuid 实时比对一致才可信（重装系统会换 MachineGuid，届时强制重算）
    const cached = readCache(cacheDir)
    if (cached && cached.machineGuid === machineGuid) {
      resolvedCode = cached.code
      return resolvedCode
    }
    const boardRaw = await readBoardUuid()
    const boardUuid = isUsableBoardUuid(boardRaw) ? boardRaw.toUpperCase() : ''
    resolvedCode = composeCode(machineGuid, boardUuid)
    writeCache(cacheDir, { v: 1, machineGuid, boardUuid, code: resolvedCode, savedAt: new Date().toISOString() })
    return resolvedCode
  })()
  return initialized
}

/** 同步取当前设备码。未初始化（冒烟脚本/异常路径）时回退旧口径，绝不抛错。 */
export function getDeviceCode(): string {
  return resolvedCode || legacyDeviceCode()
}
