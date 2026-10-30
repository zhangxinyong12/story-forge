// 应用内验收驱动（CDP，只抓应用自身 web 内容，不碰系统屏幕）：
// 1) 等待登录门出现并截图  2) 填卡密自动激活  3) 等待主界面并截图
// 用法：node scripts/cdp-acceptance.cjs <CDK> [port]
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const cdk = process.argv[2];
const port = Number(process.argv[3] || 9222);
const outDir = process.env.ACCEPT_OUT || path.join(process.cwd(), 'accept_out');

function getJson(u) {
  return new Promise((resolve, reject) => {
    http.get(u, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findPageTarget() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await getJson(`http://127.0.0.1:${port}/json/list`);
      const page = list.find((t) => t.type === 'page' && /index\.html|localhost|127\.0\.0\.1/.test(t.url) && !/worker/.test(t.url));
      if (page) return page;
    } catch { /* not ready */ }
    await sleep(1000);
  }
  throw new Error('找不到主窗口 CDP target');
}

let msgId = 0;
const pending = new Map();
function send(ws, method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evalJs(ws, expression) {
  const r = await send(ws, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('eval 失败: ' + JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 300));
  return r.result?.value;
}

async function screenshot(ws, name) {
  fs.mkdirSync(outDir, { recursive: true });
  const r = await send(ws, 'Page.captureScreenshot', { format: 'png' });
  const file = path.join(outDir, name);
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  console.log('截图:', file);
}

(async () => {
  if (!cdk) throw new Error('用法：node cdp-acceptance.cjs <CDK> [port]');
  const target = await findPageTarget();
  console.log('target:', target.url);
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  });
  await send(ws, 'Page.enable');

  // 1) 等登录门或主界面（打包版可能已带会话直接进主界面）
  let gate = false;
  let alreadyAuthed = false;
  for (let i = 0; i < 45; i++) {
    gate = await evalJs(ws, `!!document.querySelector('input.field.font-mono')`).catch(() => false);
    alreadyAuthed = await evalJs(ws, `!!document.querySelector('aside')`).catch(() => false);
    if (gate || alreadyAuthed) break;
    await sleep(1000);
  }
  if (!gate && !alreadyAuthed) throw new Error('登录门与主界面均未出现');
  console.log(alreadyAuthed ? '已带会话直接进入主界面（会话恢复 ✓）' : '登录门出现');
  const bodyText = await evalJs(ws, `document.body.innerText.slice(0, 200)`);
  console.log('页面文案:', JSON.stringify(bodyText));
  await screenshot(ws, '1-login-gate.png');

  // 2) React 受控输入 + 点击激活（已授权则跳过）
  if (gate) {
    await evalJs(ws, `(() => {
      const input = document.querySelector('input.field.font-mono');
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(cdk)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return input.value.length;
    })()`);
    await evalJs(ws, `(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('激活并进入'));
      btn.click();
      return btn.textContent;
    })()`);
  }

  // 3) 等主界面（侧栏出现 = 已授权）
  let main = false;
  for (let i = 0; i < 30; i++) {
    main = await evalJs(ws, `!!document.querySelector('aside')`).catch(() => false);
    if (main) break;
    await sleep(1000);
  }
  if (!main) {
    const body = await evalJs(ws, `document.body.innerText.slice(0, 300)`);
    throw new Error('激活后未进入主界面，当前文案: ' + JSON.stringify(body));
  }
  const sidebar = await evalJs(ws, `(document.querySelector('aside')?.innerText || '').replace(/\\n/g, ' | ').slice(0, 200)`);
  console.log('侧栏内容:', sidebar);
  await screenshot(ws, '2-main-ui.png');

  // 4) 退出登录验证门重新出现
  await evalJs(ws, `[...document.querySelectorAll('aside button')].find(b => b.textContent.includes('退出登录'))?.click()`);
  await sleep(1500);
  const backToGate = await evalJs(ws, `!!document.querySelector('input.field.font-mono')`);
  console.log('退出登录回到登录门:', backToGate ? '✓' : '✗');
  await screenshot(ws, '3-back-to-gate.png');

  console.log('ACCEPTANCE OK');
  ws.close();
  process.exit(0);
})().catch((e) => { console.error('ACCEPTANCE FAIL:', e.message); process.exit(1); });
