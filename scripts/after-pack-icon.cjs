const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')

function findRcedit() {
  const cacheRoot = path.join(process.env.LOCALAPPDATA || '', 'electron-builder', 'Cache', 'winCodeSign')
  if (!fs.existsSync(cacheRoot)) return null
  const entries = fs.readdirSync(cacheRoot, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(cacheRoot, entry.name, 'rcedit-x64.exe')
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return

  const iconPath = path.join(context.packager.projectDir, 'build', 'icon.ico')
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  const rceditPath = findRcedit()

  if (!rceditPath) throw new Error('未找到 rcedit-x64.exe，无法写入 Windows exe 图标')
  if (!fs.existsSync(iconPath)) throw new Error(`Windows 图标不存在：${iconPath}`)
  if (!fs.existsSync(exePath)) throw new Error(`应用 exe 不存在：${exePath}`)

  const result = spawnSync(rceditPath, [exePath, '--set-icon', iconPath], { stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`写入 Windows exe 图标失败：${result.status ?? result.error?.message ?? 'unknown'}`)

  // 反篡改批次2（2026-10-29）：关后门 fuses + asar 完整性校验，见 flip-fuses.cjs 顶部说明。
  await require('./flip-fuses.cjs').default(context)
}
