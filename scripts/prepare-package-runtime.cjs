// 打包资源准备（electron-builder 之前跑，npm run dist 已自动带）：
//   build/bin/ffmpeg.exe、node.exe  ← ffmpeg 6.1.1 essentials（npmmirror ffmpeg-static 镜像，79MB；
//                                      ffprobe 已裁掉，校验走纯 ffmpeg）+ 系统 node v24 副本
//   build/coli-runtime/node_modules/** ← @marswave/coli 及其运行时依赖闭包（独立 node 只能读
//                                        asar 外的文件，coli 必须平铺进 resources）
// 幂等：已就绪的文件跳过；缺失时报错并给出获取指引。
// 用法：node scripts/prepare-package-runtime.cjs
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const BIN = path.join(ROOT, 'build', 'bin');
const RUNTIME_NM = path.join(ROOT, 'build', 'coli-runtime', 'node_modules');

// 本机 node v24.14 的 fs.cpSync 对递归目录会静默原生崩溃（exit 127，无异常无输出，任何目录都崩），
// 目录复制一律走 Windows 自带 robocopy（退出码 <8 均为成功：0=无文件 1=已复制 2=含额外 3=1+2）。
function copyDirRobocopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  let status;
  try {
    // robocopy 退出码 1/2/3 都是成功（execFileSync 会当异常抛，需捕获判读）
    execFileSync('robocopy', [src, dest, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'pipe' });
  } catch (e) {
    status = e.status;
    if (status === undefined || status === null || status >= 8) throw new Error(`robocopy 失败(${status})：${src} → ${dest}`);
  }
}

function copyIfAbsent(src, dest, label) {
  if (fs.existsSync(dest)) {
    console.log(`[prep] ${label} 已就绪，跳过`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log(`[prep] ${label}: ${src} → ${path.relative(ROOT, dest)} (${(fs.statSync(dest).size / 1024 / 1024).toFixed(1)} MB)`);
}

// —— 1) ffmpeg.exe（gyan essentials 6.1.1，npmmirror ffmpeg-static 镜像）与 node.exe ——
const ffmpegPath = path.join(BIN, 'ffmpeg.exe');
if (!fs.existsSync(ffmpegPath)) {
  throw new Error(`缺少 ${path.relative(ROOT, ffmpegPath)}。获取：curl -o ffmpeg.gz "https://registry.npmmirror.com/-/binary/ffmpeg-static/b6.1.1/ffmpeg-win32-x64.gz" 后 gunzip 改名放入 build/bin/`);
}
console.log(`[prep] ffmpeg.exe 已就绪 (${(fs.statSync(ffmpegPath).size / 1024 / 1024).toFixed(1)} MB)`);
const nodeReal = 'C:/Program Files/nodejs/node.exe';
if (!fs.existsSync(nodeReal)) throw new Error('找不到系统 node.exe（C:/Program Files/nodejs）。请安装 Node.js LTS');
copyIfAbsent(nodeReal, path.join(BIN, 'node.exe'), 'node.exe');

// —— 2) coli 运行时闭包：让 npm 自己解析（手工遍历无法表达嵌套去重，如 native-say→fkill→taskkill
//      下挂的 execa@3/onetime@5 嵌套副本）。固定与仓库同版本，产物 = build/coli-runtime/node_modules。
const COLI_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', '@marswave', 'coli', 'package.json'), 'utf8')).version;
const runtimePkg = path.join(ROOT, 'build', 'coli-runtime', 'package.json');
const runtimeNm = path.join(ROOT, 'build', 'coli-runtime', 'node_modules');
if (!fs.existsSync(path.join(runtimeNm, '@marswave', 'coli'))) {
  fs.rmSync(path.join(ROOT, 'build', 'coli-runtime'), { recursive: true, force: true });
  fs.mkdirSync(path.join(ROOT, 'build', 'coli-runtime'), { recursive: true });
  fs.writeFileSync(runtimePkg, JSON.stringify({ name: 'reelbook-coli-runtime', private: true, version: '1.0.0' }, null, 2));
  // ⚠️ 新版 Node 禁 spawnSync('npm'/'npm.cmd')（.cmd 限制：前者 ENOENT 后者 EINVAL）——
  // 按本仓库 db-push-production.cjs 同款解法：node 直调 npm-cli.js 入口
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  execFileSync(process.execPath, [npmCli, 'i', `@marswave/coli@${COLI_VERSION}`, '--omit=dev', '--no-audit', '--no-fund',
    '--registry=https://registry.npmmirror.com'], { cwd: path.join(ROOT, 'build', 'coli-runtime'), stdio: 'inherit' });
}
const coliCount = fs.readdirSync(runtimeNm).length;
console.log(`[prep] coli 运行时闭包（npm 解析，coli@${COLI_VERSION}）：${coliCount} 个顶层包 → ${path.relative(ROOT, RUNTIME_NM)}`);
console.log('[prep] 打包资源就绪');
