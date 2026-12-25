// 视频号助手页面注入脚本（在页面上下文经 webContents.executeJavaScript 执行，返回 JSON 字符串）
// 选择器经验来自 2026-11 真机浏览器自动化验证：
// - 控制台是 wujie 微前端，关键 DOM 在 shadowRoot 内，必须深度查询；
// - 点击必须完整鼠标事件序列（pointerdown→mousedown→pointerup→mouseup→click）且派发到最深子元素；
// - 描述框 = 点击后出现的 .input-editor contenteditable（innerHTML + InputEvent）；
// - 定时选择器 = weui-desktop-picker（日历 td 含上下月尾格，本月在「1」后跟「2」的起点起算）。
// 每个脚本自包含公共工具（前置 HELPERS），互不依赖页面残留状态。

/** 公共工具：shadow 穿透查询 / 拟人点击 / 全文本收集 */
export const HELPERS = String.raw`
function __deepRoots() {
  const roots = [document]; const stack = [document];
  while (stack.length) {
    const r = stack.pop();
    for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); stack.push(el.shadowRoot); }
  }
  return roots;
}
function __deepAll(selector) {
  const out = [];
  for (const r of __deepRoots()) out.push(...r.querySelectorAll(selector));
  return out;
}
function __deepQuery(selector) { return __deepAll(selector)[0] || null; }
function __visible(el) { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }
function __deepest(el, x, y) {
  let cur = el;
  for (;;) {
    const scope = cur.shadowRoot || cur;
    let hit = null;
    for (const k of scope.querySelectorAll('*')) {
      const r = k.getBoundingClientRect();
      if (r.width && r.height && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) { hit = k; break; }
    }
    if (!hit) break;
    cur = hit;
  }
  return cur;
}
function __click(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const x = r.left + Math.max(1, Math.min(r.width / 2, 24));
  const y = r.top + Math.max(1, Math.min(r.height / 2, 16));
  const t = __deepest(el, x, y);
  const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0 };
  t.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  t.dispatchEvent(new MouseEvent('mousedown', base));
  t.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
  t.dispatchEvent(new MouseEvent('mouseup', base));
  t.dispatchEvent(new MouseEvent('click', base));
  return true;
}
function __clickText(texts, selector, exact) {
  const sel = selector || 'button, a, span, div, p, li, label';
  for (const r of __deepRoots()) {
    for (const el of r.querySelectorAll(sel)) {
      const t = (el.textContent || '').trim();
      if (!t || t.length > 24 || !__visible(el)) continue;
      const hit = exact ? texts.some(x => t === x) : texts.some(x => t.includes(x));
      if (hit) { __click(el); return true; }
    }
  }
  return false;
}
function __allText() {
  let t = document.body ? document.body.innerText : '';
  for (const r of __deepRoots()) { if (r !== document) { try { t += '\n' + r.textContent; } catch (e) {} } }
  return t;
}
`;

const wrap = (body: string): string => `${HELPERS}\n(async () => {\n${body}\n})()`;

/** 打开发布入口：在内容管理列表页点「发表视频」等按钮，等落 /post/create 且上传控件出现。
 * ⚠️ 脚本内禁止 location.href 跳页——会销毁自身执行上下文使 executeJavaScript 永久挂起；
 * 跳页由 runner 的 win.loadURL 完成，本脚本只在目标页上点击。 */
export const jsOpenPublish = wrap(String.raw`
  let clicked = __clickText(['发表视频', '发视频', '发布视频'], 'button, a, span, div, p');
  for (let i = 0; i < 4 && !clicked; i++) {
    await new Promise(r => setTimeout(r, 3000));
    clicked = __clickText(['发表视频', '发视频', '发布视频'], 'button, a, span, div, p');
  }
  for (let i = 0; i < 10; i++) {
    if (__deepAll('input[type=file]').length) break;
    await new Promise(r => setTimeout(r, 2500));
  }
  await new Promise(r => setTimeout(r, 1500));
  return JSON.stringify({ clicked, url: location.href.slice(0, 90), fileInputs: __deepAll('input[type=file]').length });
`);

/** 页面就绪探测：上传控件 / 描述框 / 发表按钮状态 */
export const jsProbeForm = wrap(String.raw`
  const btns = __deepAll('button').filter(__visible);
  const pub = btns.find(b => (b.textContent || '').trim() === '发表');
  return JSON.stringify({
    fileInputs: __deepAll('input[type=file]').length,
    editors: __deepAll('.input-editor').length,
    publishFound: Boolean(pub),
    publishDisabled: pub ? Boolean(pub.disabled) : null,
  });
`);

/** 上传视频：fetch 本地文件服务 → File → DataTransfer → 注入 input[type=file] */
export const jsUploadVideo = (fileUrl: string): string => wrap(String.raw`
  const inputs = __deepAll('input[type=file]');
  if (!inputs.length) return JSON.stringify({ ok: false, error: '未找到上传控件' });
  const input = inputs.find(i => (i.accept || '').includes('video')) || inputs[0];
  try {
    const resp = await fetch(${JSON.stringify(fileUrl)});
    if (!resp.ok) return JSON.stringify({ ok: false, error: '本地文件服务 HTTP ' + resp.status });
    const blob = await resp.blob();
    const file = new File([blob], 'video.mp4', { type: 'video/mp4' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return JSON.stringify({ ok: true, size: blob.size });
  } catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }
`);

/** 设置自定义封面：点开封面入口 → （弹窗内）点上传 → 注入图片 → 确认。
 * 失败由执行器降级跳过（发布页保留默认截帧），选择器需真机回归。 */
export const jsUploadCover = (fileUrl: string): string => wrap(String.raw`
  // 1) 点开封面入口（入口文案多态：编辑/选择/更换封面）
  if (!__clickText(['编辑封面', '选择封面', '更换封面', '设置封面', '封面'], 'button, a, span, div, p, li, label')) {
    return JSON.stringify({ ok: false, error: '未找到封面入口' });
  }
  await new Promise(r => setTimeout(r, 1200));
  // 2) 弹窗内若需再点一次「上传封面 / 本地上传」类入口
  __clickText(['上传封面', '上传图片', '本地上传', '点击上传'], 'button, a, span, div, p, li, label');
  await new Promise(r => setTimeout(r, 800));
  // 3) 注入图片文件（accept 含 image 的控件）
  const inputs = __deepAll('input[type=file]');
  const input = inputs.find(i => (i.accept || '').toLowerCase().includes('image'));
  if (!input) return JSON.stringify({ ok: false, error: '未找到图片上传控件（页面可能改版）' });
  try {
    const resp = await fetch(${JSON.stringify(fileUrl)});
    if (!resp.ok) return JSON.stringify({ ok: false, error: '本地文件服务 HTTP ' + resp.status });
    const blob = await resp.blob();
    const file = new File([blob], 'cover.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 1800));
    // 4) 确认弹窗（有的流程直接生效，无确认按钮也视为成功）
    const confirmed = __clickText(['确定', '完成'], 'button, a, span', true)
      || __clickText(['选定', '使用此封面', '完成'], 'button, a, span');
    await new Promise(r => setTimeout(r, 800));
    return JSON.stringify({ ok: true, confirmed: Boolean(confirmed) });
  } catch (e) { return JSON.stringify({ ok: false, error: String((e && e.message) || e) }); }
`);

/** 上传进度探测：解析「上传/转码 xx%」或任意百分比进度条文字；「取消上传」按钮在 = 仍在传 */
export const jsUploadProgress = wrap(String.raw`
  const t = __allText();
  const m = t.match(/(?:上传|转码)[^\n]{0,12}?(\d+)%/) || t.match(/(\d{1,3})\s*%/);
  const uploading = /取消上传|上传中|重新上传/.test(t);
  return JSON.stringify({ pct: m ? Number(m[1]) : null, raw: m ? m[0] : '', uploading, editors: __deepAll('.input-editor').length });
`);

/** 填描述：点击 .input-editor → innerHTML + InputEvent（descHtml 已转义，\n→<br>） */
export const jsFillDescription = (descHtml: string): string => wrap(String.raw`
  const ed = __deepQuery('.input-editor');
  if (!ed) return JSON.stringify({ ok: false, error: '未找到描述输入框' });
  __click(ed);
  ed.focus();
  ed.innerHTML = ${JSON.stringify(descHtml)};
  ed.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
  await new Promise(r => setTimeout(r, 600));
  return JSON.stringify({ ok: true });
`);

/** 填短标题：placeholder 含「标题」的 input；找不到不阻塞（字段可能不存在） */
export const jsFillTitle = (title: string): string => wrap(String.raw`
  const inp = __deepAll('input').find(i => /标题/.test(i.placeholder || '') && !/话题|描述/.test(i.placeholder || ''));
  if (!inp) return JSON.stringify({ ok: false, error: '未找到短标题输入框' });
  __click(inp);
  inp.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  setter.call(inp, ${JSON.stringify(title)});
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(r => setTimeout(r, 400));
  return JSON.stringify({ ok: true });
`);

/** AI 内容标注：点开「视频标注」下拉 → 选「内容由AI生成」；两次尝试，失败不阻塞（用户可后续手补） */
export const jsSetAiLabel = wrap(String.raw`
  for (let attempt = 0; attempt < 2; attempt++) {
    __clickText(['视频标注', '选择视频标注', '内容标注', '标注'], 'button, a, span, div, p, li, label');
    await new Promise(r => setTimeout(r, 900));
    if (__clickText(['内容由AI', 'AI生成', '含AI'], 'button, a, span, div, li, p, option')) {
      await new Promise(r => setTimeout(r, 500));
      return JSON.stringify({ ok: true });
    }
  }
  return JSON.stringify({ ok: false, error: '未找到标注下拉或「AI生成」选项' });
`);

/** 定时发表：勾选定时 → 日期面板（必要时翻月）→ 选日 → 时/分列 → 确定 */
export const jsSetSchedule = (y: number, m: number, d: number, hh: number, mi: number): string =>
  wrap(String.raw`
  if (!__clickText(['定时发表', '定时发布'], 'button, label, span, div, p')) return JSON.stringify({ ok: false, error: '未找到「定时发表」选项' });
  await new Promise(r => setTimeout(r, 900));
  const dateBtn = __deepQuery('.weui-desktop-picker__date')
    || __deepAll('[class*="picker"] input, [class*="picker"] span').find(__visible) || null;
  __click(dateBtn);
  await new Promise(r => setTimeout(r, 900));
  // 面板头「YYYY年M月」→ 需要翻几页就点几次「下月」（目标最多跨 1 个月）
  for (let i = 0; i < 2; i++) {
    const head = (__allText().replace(/\s+/g, '')).match(new RegExp(${JSON.stringify(String(y))} + '年(\\d{1,2})月'));
    const curM = head ? Number(head[1]) : ${JSON.stringify(m)};
    if (curM === ${JSON.stringify(m)}) break;
    const next = __deepAll('button, a, span, i').find(el => ['下月', '下一月', '›', '》'].includes((el.textContent || '').trim()));
    if (!next) break;
    __click(next);
    await new Promise(r => setTimeout(r, 700));
  }
  // 日历：td 含上下月尾格；本月起点 = 「1」后紧跟「2」的位置
  const tds = __deepAll('table td').filter(td => (td.textContent || '').trim() && __visible(td));
  let start = -1;
  for (let i = 0; i + 1 < tds.length; i++) {
    if ((tds[i].textContent || '').trim() === '1' && (tds[i + 1].textContent || '').trim() === '2') { start = i; break; }
  }
  if (start < 0) return JSON.stringify({ ok: false, error: '日历网格未识别' });
  const cell = tds[start + ${JSON.stringify(d)} - 1];
  if (!cell) return JSON.stringify({ ok: false, error: '未找到目标日期格子' });
  __click(cell);
  await new Promise(r => setTimeout(r, 700));
  // 时/分列：点叶子数字（兼容「20」与「20时」两种文案）
  const pickTime = (val, unit) => {
    const want = [String(val), String(val) + unit];
    const els = __deepAll('li, span, div, p').filter(el =>
      el.children.length === 0 && __visible(el) && want.includes((el.textContent || '').trim()));
    const el = els.length ? els[els.length - 1] : null;
    if (!el) return false;
    try { el.scrollIntoView({ block: 'center' }); } catch (e) {}
    __click(el);
    return true;
  };
  pickTime(${JSON.stringify(hh)}, '时');
  await new Promise(r => setTimeout(r, 500));
  pickTime(${JSON.stringify(mi)}, '分');
  await new Promise(r => setTimeout(r, 500));
  if (!__clickText(['确定'], 'button, a, span', true) && !__clickText(['确 定', '确定'], 'button, a, span')) {
    return JSON.stringify({ ok: false, error: '未找到「确定」按钮' });
  }
  await new Promise(r => setTimeout(r, 600));
  return JSON.stringify({ ok: true });
`);

/** 点「发表」（精确匹配，避免误中「定时发表」）→ 兜底确认弹窗 → 采集成功特征 */
export const jsPublish = wrap(String.raw`
  const btns = __deepAll('button').filter(b => __visible(b) && !b.disabled);
  const pub = btns.find(b => (b.textContent || '').trim() === '发表');
  if (!pub) return JSON.stringify({ ok: false, error: '未找到可用的「发表」按钮（可能上传/校验未完成）' });
  __click(pub);
  await new Promise(r => setTimeout(r, 3000));
  __clickText(['确认发表', '确定', '确认'], 'button, a, span');
  await new Promise(r => setTimeout(r, 2500));
  const t = __allText();
  // 成功特征必须含「发表/发布」动词——裸「将于」会误匹配页面上无关公告（如小店开通横幅）
  const scheduled = t.match(/将于[^。\n]{0,30}(发表|发布)/);
  const success = scheduled || t.includes('发布成功') || t.includes('发表成功');
  return JSON.stringify({
    ok: Boolean(success),
    note: scheduled ? scheduled[0] : (success ? '发布成功' : ''),
    tail: t.slice(0, 300),
  });
`);

/** 发布后成功特征探测（无点击；供发表后轮询页面跳转/提示） */
export const jsFinalProbe = wrap(String.raw`
  const t = __allText();
  // 成功特征必须含「发表/发布」动词——裸「将于」会误匹配页面上无关公告（如小店开通横幅）
  const scheduled = t.match(/将于[^。\n]{0,30}(发表|发布)/);
  const success = scheduled || t.includes('发布成功') || t.includes('发表成功');
  return JSON.stringify({ ok: Boolean(success), note: scheduled ? scheduled[0] : (success ? '发布成功' : '') });
`);
