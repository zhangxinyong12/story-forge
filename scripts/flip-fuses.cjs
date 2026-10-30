// Electron fuses 加固（2026-10-29 反篡改批次2）：挂在 afterPack（图标写入之后）执行。
// ① 关后门：RunAsNode/NODE_OPTIONS/远程调试 —— 堵「用 ELECTRON_RUN_AS_NODE 在 asar 体系外
//    跑任意脚本」「注入 NODE_OPTIONS」「--inspect 挂调试器读内存」三条旁路；
// ② 开 asar 完整性校验 + 只许从 asar 加载应用：app.asar 被改动一个字节即拒绝启动，
//    配合 electron-builder 打包时已嵌入 exe 的 asar integrity 资源生效。
//    （bootstrap 解密 protectedMain.enc 的指纹校验是应用层第一层，这里是运行时第二层。）
// cookieEncryption 开启：Chromium cookie 落盘 DPAPI 加密。
// ⚠️ fuses 只作用于打包产物（afterPack 阶段），dev 运行完全不受影响。
const path = require('path')
const { flipFuses, FuseV1Options, FuseVersion } = require('@electron/fuses')

exports.default = async function flipProtectFuses(context) {
  if (context.electronPlatformName !== 'win32') return
  const exePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  const result = await flipFuses(exePath, {
    version: FuseVersion.V1,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
  })
  const fused = Object.entries(result.fuses ?? {})
    .filter(([, v]) => typeof v === 'boolean')
    .map(([k, v]) => `${k}=${v}`)
    .join(' ')
  console.log(`[flip-fuses] ${exePath}`)
  console.log(`[flip-fuses] ${fused || 'flipped'}`)
}
