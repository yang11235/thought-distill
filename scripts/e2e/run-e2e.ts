/**
 * 真实 Chrome 端到端测试：
 * 用 puppeteer-core 启动本机 Chrome，加载 dist/ 里的未打包扩展，通过本地 HTTPS 服务器
 * （配合 --host-resolver-rules 把 chatgpt.com / gemini.google.com 指向 127.0.0.1）提供测试夹具页，
 * 验证：默认无常驻控件 → 点击浮窗开启选择模式 → 直接点击段落 / 行块 / 表格选中 → 大尺寸勾选控件 →
 * 相邻句子控件与批注框不重叠 → 内联批注 → 全选本条 → 抽屉 → 三种导出下载 → 复制 →
 * 发送任务到 WorkBuddy / DSH → 刷新恢复 → SPA 会话隔离 → 清空 → Gemini 全流程 →
 * popup 统计 → pending 会话 ID 迁移 → 细化选择夹具。
 *
 * 运行：npm run e2e（需要先 npm run build，且本机安装了 Chrome）
 */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:https';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import {
  CHATGPT_CONV_2_HTML,
  CHATGPT_HTML,
  CHATGPT_NEW_HTML,
  CHATGPT_RICH_HTML,
  CHATGPT_SCROLL_HTML,
  GEMINI_CONV_2_HTML,
  GEMINI_HTML,
  extractBody,
  extractTitle,
} from '../fixtures';

const here = fileURLToPath(new URL('.', import.meta.url));
const rootDir = resolve(here, '../..');
const extPath = resolve(rootDir, 'dist');
const docsDir = resolve(rootDir, 'docs');
const CHROME_PATH = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

const CODE_ANNOTATION = '保留完整 JSON，不要改写字段与缩进';
const DRAWER_ANNOTATION = '作为总论点';
const GEMINI_ANNOTATION = '保留完整函数签名';

const ROUTES: Record<string, string> = {
  'chatgpt.com/': CHATGPT_HTML,
  'chatgpt.com/c/e2e-chatgpt-1': CHATGPT_HTML,
  'chatgpt.com/c/e2e-chatgpt-2': CHATGPT_CONV_2_HTML,
  'chatgpt.com/c/e2e-rich': CHATGPT_RICH_HTML,
  'chatgpt.com/c/e2e-scroll': CHATGPT_SCROLL_HTML,
  'chatgpt.com/c/e2e-new-layout': CHATGPT_NEW_HTML,
  'chatgpt.com/c/e2e-drag': CHATGPT_HTML,
  'gemini.google.com/app/e2e-gemini-1': GEMINI_HTML,
  'gemini.google.com/app/e2e-gemini-2': GEMINI_CONV_2_HTML,
};

// ==================================================================== 断言
const failures: string[] = [];
let passed = 0;
let notes = 0;

function section(title: string): void {
  console.log(`\n[${title}]`);
}
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function note(text: string): void {
  notes += 1;
  console.log(`  · ${text}`);
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitUntil(fn: () => Promise<boolean>, desc: string, timeout = 6000): Promise<void> {
  const start = Date.now();
  let lastErr = '';
  while (Date.now() - start < timeout) {
    try {
      if (await fn()) return;
    } catch (error) {
      lastErr = String(error);
    }
    await sleep(100);
  }
  throw new Error(`等待超时（${timeout}ms）：${desc}${lastErr ? ` / ${lastErr}` : ''}`);
}

// ==================================================================== 页面辅助
interface ShadowSnapshot {
  fab: string;
  progress: string;
  fabHidden: boolean;
  selecting: boolean;
  startDisabled: boolean;
  hintShown: boolean;
  drawerOpen: boolean;
  selectedStat: string;
  annotStat: string;
  totalStat: string;
  convTitle: string;
  selectToggleText: string;
  clearLabel: string;
  clearDisabled: boolean;
  toast: string;
  toastShown: boolean;
  exportDisabled: boolean;
  sendDisabled: boolean;
  emptyTitle: string;
  cards: Array<{ id: string; index: string; meta: string; content: string; annotation: string }>;
}

async function getShadow(page: Page): Promise<ShadowSnapshot> {
  return page.evaluate(() => {
    const sr = document.getElementById('thought-distill-root')?.shadowRoot;
    if (!sr) throw new Error('未找到 Shadow DOM 宿主 #thought-distill-root');
    const txt = (sel: string): string => sr.querySelector(sel)?.textContent?.trim() ?? '';
    const clear = sr.querySelector('.clear-btn') as HTMLButtonElement | null;
    const exportButtons = Array.from(sr.querySelectorAll<HTMLButtonElement>('.export-btns .btn'));
    const sendButtons = Array.from(sr.querySelectorAll<HTMLButtonElement>('.send-row .btn'));
    const fabWrap = sr.querySelector('.fab-wrap');
    const fabStart = sr.querySelector('.fab-start') as HTMLButtonElement | null;
    return {
      fab: txt('.fab-text'),
      progress: txt('.fab-progress-text'),
      fabHidden: fabWrap?.classList.contains('is-hidden') ?? false,
      selecting: fabWrap?.classList.contains('is-selecting') ?? false,
      startDisabled: fabStart?.disabled ?? false,
      hintShown: sr.querySelector('.select-hint')?.classList.contains('is-show') ?? false,
      drawerOpen: sr.querySelector('.drawer')?.classList.contains('is-open') ?? false,
      selectedStat: txt('.stat-selected'),
      annotStat: txt('.stat-annot'),
      totalStat: txt('.stat-total'),
      convTitle: txt('.conv-title'),
      selectToggleText: txt('.select-toggle-text'),
      clearLabel: txt('.clear-btn'),
      clearDisabled: clear?.disabled ?? false,
      toast: txt('.toast'),
      toastShown: sr.querySelector('.toast')?.classList.contains('is-show') ?? false,
      exportDisabled: exportButtons.length > 0 && exportButtons.every((b) => b.disabled),
      sendDisabled: sendButtons.length > 0 && sendButtons.every((b) => b.disabled),
      emptyTitle: txt('.empty-title'),
      cards: Array.from(sr.querySelectorAll('.card')).map((card) => ({
        id: (card as HTMLElement).dataset.id ?? '',
        index: card.querySelector('.card-index')?.textContent?.trim() ?? '',
        meta: card.querySelector('.card-meta')?.textContent?.trim() ?? '',
        content: card.querySelector('.card-content')?.textContent ?? '',
        annotation: (card.querySelector('textarea.card-annotation') as HTMLTextAreaElement | null)?.value ?? '',
      })),
    };
  });
}

/** 用真实鼠标点击 Shadow DOM 内的元素（取包围盒中心坐标） */
async function shadowClick(page: Page, selector: string): Promise<void> {
  const point = await page.evaluate((sel) => {
    const sr = document.getElementById('thought-distill-root')?.shadowRoot;
    const el = sr?.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, selector);
  if (!point) throw new Error(`Shadow DOM 中找不到可点击元素：${selector}`);
  await page.mouse.click(point.x, point.y);
}

async function selectedCount(page: Page): Promise<number> {
  const s = await getShadow(page);
  const match = s.selectedStat.match(/已选 (\d+) 段/);
  return match ? Number(match[1]) : -1;
}

async function waitSelected(page: Page, count: number, desc = ''): Promise<void> {
  await waitUntil(async () => (await selectedCount(page)) === count, desc || `已选 ${count} 段`);
}

/** 确保处于选择模式（抽屉若打开先关闭；未开启则点击「开始选择」） */
async function ensureSelecting(page: Page): Promise<void> {
  let s = await getShadow(page);
  if (s.drawerOpen) {
    await shadowClick(page, '.close-btn');
    await waitUntil(async () => !(await getShadow(page)).drawerOpen, '抽屉关闭');
    s = await getShadow(page);
  }
  if (!s.selecting) {
    await shadowClick(page, '.fab-start');
    await waitUntil(async () => (await getShadow(page)).selecting, '进入选择模式');
  }
}

async function exitSelecting(page: Page): Promise<void> {
  if ((await getShadow(page)).selecting) {
    await page.keyboard.press('Escape');
    await waitUntil(async () => !(await getShadow(page)).selecting, '退出选择模式');
  }
}

/** 打开抽屉：空闲时点击统计胶囊；选择中点击「完成」（退出选择并打开面板） */
async function openDrawer(page: Page): Promise<void> {
  const s = await getShadow(page);
  if (s.drawerOpen) return;
  await shadowClick(page, s.selecting ? '.fab-done' : '.fab');
  await waitUntil(async () => (await getShadow(page)).drawerOpen, '抽屉打开');
  await sleep(420); // 等滑入动画结束
}

/** 在选择模式下直接点击段落 / 行块本体（真实鼠标坐标） */
async function clickBlockBody(page: Page, selector: string, expected = true): Promise<void> {
  await ensureSelecting(page);
  const before = await selectedCount(page);
  await page.evaluate((sel) => {
    document.querySelector(sel)?.scrollIntoView({ block: 'center' });
  }, selector);
  await sleep(80);
  const point = await page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return { x: rect.left + Math.min(rect.width / 2, 60), y: rect.top + rect.height / 2 };
  }, selector);
  if (!point) throw new Error(`找不到可点击内容元素：${selector}`);
  await page.mouse.click(point.x, point.y);
  const target = expected ? before + 1 : before - 1;
  await waitSelected(page, target, `${selector} 点击后已选 ${target} 段`);
}

/** 选择模式下点击覆盖层里的复选框，等待 aria-checked 变为目标值 */
async function clickBlockCheck(page: Page, blockId: string, expected = true): Promise<void> {
  await ensureSelecting(page);
  const selector = `.td-overlay .td-controls[data-td-for="${blockId}"] .td-check`;
  await page.waitForSelector(selector, { timeout: 3000 });
  await page.click(selector);
  await waitUntil(
    async () => (await page.$eval(selector, (el) => el.getAttribute('aria-checked'))) === String(expected),
    `${blockId} 勾选状态变为 ${expected}`,
  );
}

/** 点击一段文字所在文本节点的中心坐标（用于行块级别的精确点击） */
async function clickTextNode(page: Page, text: string): Promise<void> {
  const point = await page.evaluate((needle) => {
    const root = document.querySelector('.markdown') ?? document.body;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node) {
      if ((node.textContent ?? '').includes(needle)) break;
      node = walker.nextNode();
    }
    if (!node) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    return { x: rect.left + Math.min(rect.width / 2, 30), y: rect.top + rect.height / 2 };
  }, text);
  if (!point) throw new Error(`找不到文本节点：${text}`);
  await page.mouse.click(point.x, point.y);
}

/** 在页面主世界模拟 SPA 路由切换：pushState + 替换 <main> + popstate */
async function spaNavigate(page: Page, pathname: string, html: string): Promise<void> {
  await page.evaluate(
    ({ nextPath, body, title }) => {
      history.pushState({}, '', nextPath);
      const parsed = new DOMParser().parseFromString(body, 'text/html');
      const pick = (doc: Document): Element | null => doc.querySelector('main') ?? doc.querySelector('.conversation');
      const current = pick(document);
      const next = pick(parsed);
      if (current && next) current.innerHTML = next.innerHTML;
      else document.body.innerHTML = parsed.body.innerHTML;
      document.title = title;
      window.dispatchEvent(new PopStateEvent('popstate'));
    },
    { nextPath: pathname, body: extractBody(html), title: extractTitle(html) },
  );
  await sleep(1100); // 等 popstate → 卸载 / 加载状态 / 重扫，以及 MutationObserver 300ms 防抖
}

// tsx（esbuild keepNames）会给传给 page.evaluate 的具名内部函数注入 `__name(...)` 调用，
// 浏览器页面里没有这个辅助函数；在页面脚本执行前注入一个透传 shim 即可。
const NAME_SHIM = 'globalThis.__name = globalThis.__name || function (fn) { return fn; };';

async function preparePage(page: Page): Promise<void> {
  try {
    await page.evaluateOnNewDocument(NAME_SHIM);
  } catch {
    // chrome:// 等受限页面无法注入，忽略
  }
}

async function shimPage(page: Page): Promise<void> {
  try {
    await page.evaluate(NAME_SHIM);
  } catch {
    // 忽略
  }
}

async function openPopup(browser: Browser, extId: string): Promise<Page> {
  const page = await browser.newPage();
  await preparePage(page);
  await page.goto(`chrome-extension://${extId}/popup/index.html`, { waitUntil: 'domcontentloaded' });
  await shimPage(page);
  return page;
}

type StoredState = {
  platform: string;
  conversation_id: string;
  title: string;
  url: string;
  updated_at: number;
  items: Array<{
    id: string;
    turn_index: number;
    role: string;
    type: string;
    content_md: string;
    annotation: string;
    selected_at: number;
  }>;
};

async function readStorage(page: Page): Promise<Record<string, StoredState>> {
  return page.evaluate(
    () =>
      new Promise<Record<string, StoredState>>((resolveAll) => {
        const api = (
          globalThis as unknown as {
            chrome: { storage: { local: { get: (keys: null, cb: (all: Record<string, StoredState>) => void) => void } } };
          }
        ).chrome;
        api.storage.local.get(null, (all) => resolveAll(all));
      }),
  );
}

// ==================================================================== 下载辅助
async function waitForDownload(dir: string, pattern: RegExp, timeout = 10000): Promise<{ file: string; content: string }> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const names = readdirSync(dir).filter((name) => pattern.test(name) && !name.endsWith('.crdownload'));
    if (names.length > 0) {
      const file = join(dir, names[0]);
      const size1 = statSync(file).size;
      await sleep(150);
      const size2 = statSync(file).size;
      if (size1 === size2 && size2 > 0) return { file, content: readFileSync(file, 'utf8') };
    }
    await sleep(120);
  }
  throw new Error(`等待下载超时：${pattern}（目录内容：${readdirSync(dir).join(', ') || '空'}）`);
}

// ==================================================================== 主流程
if (!existsSync(join(extPath, 'manifest.json'))) {
  console.error('未找到 dist/manifest.json，请先执行 npm run build');
  process.exit(1);
}

// 本地测试用自签证书不随仓库分发：不存在时用 openssl 自动生成（仅用于 127.0.0.1 夹具服务器）
const certDir = join(here, 'certs');
const certPath = join(certDir, 'cert.pem');
const keyPath = join(certDir, 'key.pem');
if (!existsSync(certPath) || !existsSync(keyPath)) {
  mkdirSync(certDir, { recursive: true });
  try {
    execFileSync(
      'openssl',
      [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '3650',
        '-keyout', keyPath, '-out', certPath, '-subj', '/CN=chatgpt.com',
        '-addext', 'subjectAltName=DNS:chatgpt.com,DNS:chat.openai.com,DNS:gemini.google.com',
      ],
      { stdio: 'ignore' },
    );
    console.log('已生成 E2E 本地自签证书：scripts/e2e/certs/');
  } catch (error) {
    console.error('生成 E2E 自签证书失败，请确认已安装 openssl（Git for Windows 自带）：', error);
    process.exit(1);
  }
}
const cert = readFileSync(certPath);
const key = readFileSync(keyPath);

const server = createServer({ key, cert }, (req, res) => {
  const host = req.headers.host ?? '';
  const url = new URL(req.url ?? '/', `https://${host}`);
  if (url.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  const html = ROUTES[`${host}${url.pathname}`];
  if (!html) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`not found: ${host}${url.pathname}`);
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
});
server.on('tlsClientError', () => undefined);
await new Promise<void>((resolveListen) => server.listen(443, '127.0.0.1', resolveListen));
console.log('本地 HTTPS 夹具服务器已启动：https://chatgpt.com / https://gemini.google.com → 127.0.0.1:443');

const profileDir = mkdtempSync(join(tmpdir(), 'td-e2e-profile-'));
const downloadRoot = mkdtempSync(join(tmpdir(), 'td-e2e-downloads-'));
const dlChatgpt = join(downloadRoot, 'chatgpt');
const dlGemini = join(downloadRoot, 'gemini');
const dlDrag = join(downloadRoot, 'drag');
mkdirSync(dlChatgpt, { recursive: true });
mkdirSync(dlGemini, { recursive: true });
mkdirSync(dlDrag, { recursive: true });
if (!existsSync(docsDir)) mkdirSync(docsDir, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: true,
  userDataDir: profileDir,
  enableExtensions: [extPath],
  args: [
    '--host-resolver-rules=MAP chatgpt.com 127.0.0.1, MAP gemini.google.com 127.0.0.1, MAP chat.openai.com 127.0.0.1',
    '--ignore-certificate-errors',
    '--no-proxy-server',
    '--no-first-run',
    '--no-default-browser-check',
    '--window-size=1500,1000',
  ],
});

let extId = '';
const pageErrors: string[] = [];

try {
  console.log('浏览器：', await browser.version());

  // 下载目录
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlChatgpt, eventsEnabled: true });

  // 剪贴板权限（复制按钮测试用）
  try {
    await browser.defaultBrowserContext().overridePermissions('https://chatgpt.com', ['clipboard-read', 'clipboard-write']);
    await browser.defaultBrowserContext().overridePermissions('https://gemini.google.com', ['clipboard-read', 'clipboard-write']);
  } catch (error) {
    note(`剪贴板权限设置失败（不影响主流程）：${String(error)}`);
  }

  // ------------------------------------------------------------ 扩展加载
  section('0. 扩展加载');
  {
    const internals = await browser.newPage();
    await preparePage(internals);
    await internals.goto('chrome://extensions-internals/', { waitUntil: 'domcontentloaded' });
    await sleep(700);
    const text = await internals.evaluate(() => document.body.innerText);
    await internals.close();
    const match = text.match(/"id":\s*"([a-p]{32})"[\s\S]{0,240}?"name":\s*"[^"]*ThoughtDistill[^"]*"/);
    if (!match) throw new Error('Chrome 未加载 采思（ThoughtDistill）扩展');
    extId = match[1];
    check('Chrome 已加载未打包扩展 采思（ThoughtDistill）', true);
    console.log(`    扩展 ID：${extId}`);
  }

  const popup = await openPopup(browser, extId);
  popup.on('pageerror', (err) => pageErrors.push(`popup: ${String(err)}`));

  const page = await browser.newPage();
  await preparePage(page);
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (err) => {
    pageErrors.push(String(err));
    console.log('  [pageerror]', String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.log('  [console.error]', msg.text());
  });

  // ============================================================ ChatGPT
  section('1. ChatGPT：默认无控件 → 浮窗开启选择模式 → 点击段落 / 表格选取');
  await page.goto('https://chatgpt.com/c/e2e-chatgpt-1', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-block')).length === 15, 'ChatGPT 挂载 15 个内容块');
  check('ChatGPT 注入 15 个复选框（用户 1 + 助手 14）', (await page.$$('.td-check')).length === 15);
  check('注入 2 个「全选本条」操作条', (await page.$$('.td-turn-actions')).length === 2);
  check('悬浮球初始文案为「已选 0 段 · 0 批注」', (await getShadow(page)).fab === '已选 0 段 · 0 批注');
  {
    const idle = await page.evaluate(() => {
      const controls = document.querySelector<HTMLElement>('.td-controls')!;
      const bar = document.querySelector<HTMLElement>('.td-turn-actions')!;
      return {
        selectingAttr: document.documentElement.hasAttribute('data-td-selecting'),
        controlsDisplay: getComputedStyle(controls).display,
        barDisplay: getComputedStyle(bar).display,
      };
    });
    check(
      '默认不显示任何常驻勾选框 / 全选条（无 data-td-selecting 且控件 display:none）',
      !idle.selectingAttr && idle.controlsDisplay === 'none' && idle.barDisplay === 'none',
      JSON.stringify(idle),
    );
  }
  {
    const s = await getShadow(page);
    check('选择模式关闭时不显示提示条，开关文案为「开始选择段落」', !s.hintShown && s.selectToggleText === '开始选择段落');
  }
  // 未开启选择模式时点击段落不选中
  await page.click('h3');
  await sleep(200);
  check('未开启选择模式时点击段落不会误选', (await selectedCount(page)) === 0);

  // 点击浮窗「开始选择」→ 进入选择模式
  await shadowClick(page, '.fab-start');
  await waitUntil(async () => (await getShadow(page)).selecting, '点击开始选择进入选择模式');
  {
    const s = await getShadow(page);
    const ui = await page.evaluate(() => {
      const check = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-1"] .td-check')!;
      const controls = check.parentElement!;
      const rect = check.getBoundingClientRect();
      const cRect = controls.getBoundingClientRect();
      return {
        attr: document.documentElement.getAttribute('data-td-selecting'),
        checkW: Math.round(rect.width),
        checkH: Math.round(rect.height),
        controlsW: Math.round(cRect.width),
        controlsH: Math.round(cRect.height),
        display: getComputedStyle(controls).display,
      };
    });
    check('点击「开始选择」进入选择模式：页面出现勾选控件与提示条', s.selecting && s.hintShown && s.progress === '选择中 · 已选 0 段' && ui.attr === 'true');
    check(
      '勾选控件尺寸加大（22×22，横向一行高 22）且处于显示状态',
      ui.checkW >= 22 && ui.checkH >= 22 && ui.controlsH <= 26 && ui.controlsW >= 44 && ui.display === 'flex',
      JSON.stringify(ui),
    );
    check('选择模式抽屉开关文案为「完成选择」', s.selectToggleText === '完成选择');
  }
  {
    const layout = await page.evaluate(() => {
      const bubble = document.querySelector<HTMLElement>('.td-block[data-td-role="user"]')!;
      const controls = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-1-block-1"]')!;
      const b = bubble.getBoundingClientRect();
      const c = controls.getBoundingClientRect();
      return {
        pointerEvents: getComputedStyle(controls).pointerEvents,
        gap: Math.round(b.left - c.right),
        visible: c.width > 0,
      };
    });
    check('用户消息控件挂在气泡左侧留白区且可点击', layout.pointerEvents === 'auto' && layout.visible && layout.gap >= 8 && layout.gap <= 30, JSON.stringify(layout));
  }
  {
    const wide = await page.evaluate(() => {
      const controls = Array.from(document.querySelectorAll<HTMLElement>('.td-controls, .td-turn-actions'));
      const rects = controls.map((el) => el.getBoundingClientRect());
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        maxRight: Math.round(Math.max(...rects.map((r) => r.right))),
        minLeft: Math.round(Math.min(...rects.map((r) => r.left))),
      };
    });
    check(
      '桌面宽度下控件位于留白区且页面无横向溢出',
      wide.scrollWidth <= wide.clientWidth && wide.maxRight <= wide.clientWidth && wide.minLeft >= 0,
      JSON.stringify(wide),
    );
  }

  // 直接点击段落本体选中 / 取消
  await clickBlockBody(page, 'h3');
  check('点击段落本体即选中（标题块）', await page.$eval('.td-mark[data-td-for="turn-2-block-1"]', (el) => el.classList.contains('td-selected')));
  check('点击段落本体后对应复选框同步为选中态', (await page.$eval('.td-controls[data-td-for="turn-2-block-1"] .td-check', (el) => el.getAttribute('aria-checked'))) === 'true');
  await page.click('h3');
  await waitSelected(page, 0, '再次点击取消选中');
  check('再次点击段落本体取消选中', await page.$eval('.td-mark[data-td-for="turn-2-block-1"]', (el) => !el.classList.contains('td-selected')));

  // 窄视口：控件不溢出视口；表格可直接点击框选
  await page.setViewport({ width: 720, height: 900 });
  await sleep(350);
  {
    const narrow = await page.evaluate(() => {
      const controls = Array.from(document.querySelectorAll<HTMLElement>('.td-controls, .td-turn-actions'));
      const rects = controls.map((el) => el.getBoundingClientRect());
      return {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        maxRight: Math.round(Math.max(...rects.map((r) => r.right))),
        minLeft: Math.round(Math.min(...rects.map((r) => r.left))),
      };
    });
    check(
      '窄视口（720px）下控件自动收进内容内侧且不撑出横向滚动条',
      narrow.maxRight <= narrow.clientWidth + 1 && narrow.minLeft >= -1 && narrow.scrollWidth <= narrow.clientWidth,
      JSON.stringify(narrow),
    );
  }
  await clickBlockBody(page, 'table');
  check(
    '窄视口下直接点击表格即可框选（修复表格无法框选）',
    await page.$eval('.td-mark[data-td-for="turn-2-block-11"]', (el) => el.classList.contains('td-selected')),
  );
  await clickBlockBody(page, 'table', false);
  await waitUntil(async () => (await selectedCount(page)) === 0, '取消表格选择');
  await page.setViewport({ width: 1440, height: 900 });
  await sleep(350);

  const codeBlock = '.td-block[data-td-type="code"]';
  const tableBlock = '.td-block[data-td-type="table"]';
  const coreBlock = '.td-block[data-td-block-id="turn-2-block-2"]';
  const userBlock = '.td-block[data-td-role="user"]';

  // 覆盖层复选框真实点击
  await clickBlockCheck(page, 'turn-2-block-9');
  check('真实鼠标点击覆盖层复选框后代码块获得高亮', await page.$eval('.td-mark[data-td-for="turn-2-block-9"]', (el) => el.classList.contains('td-selected')));
  await waitSelected(page, 1, '代码块勾选生效');
  check(
    '未勾选段落不显示铅笔按钮',
    await page.$eval('.td-controls[data-td-for="turn-1-block-1"] .td-annotate', (el) => el.classList.contains('td-hidden')),
  );
  check(
    '已勾选代码块的铅笔按钮显现',
    await page.$eval('.td-controls[data-td-for="turn-2-block-9"] .td-annotate', (el) => !el.classList.contains('td-hidden')),
  );

  // 表格 + 核心观点段落
  await clickBlockCheck(page, 'turn-2-block-11');
  await clickBlockCheck(page, 'turn-2-block-2');
  await waitSelected(page, 3, '逐段勾选 3 个助手内容块');
  check('表格块与核心观点段落均可通过复选框勾选', true);

  // 全选本条 / 取消本条
  const turn2Bar = '.td-overlay .td-turn-actions[data-td-turn="2"]';
  check('第 2 轮操作条初始文案为「全选本条」', (await page.$eval(`${turn2Bar} .td-turn-btn`, (el) => el.textContent?.trim())) === '全选本条');
  await page.click(`${turn2Bar} .td-turn-btn`);
  await waitSelected(page, 14, '全选本条后共 14 段');
  check(
    '点击「全选本条」选中助手全部 14 块并切换为「取消本条」',
    (await page.$eval(`${turn2Bar} .td-turn-btn`, (el) => el.textContent?.trim())) === '取消本条' &&
      (await page.$eval(`${turn2Bar} .td-turn-count`, (el) => el.textContent?.trim())) === '14/14',
  );
  await page.click(`${turn2Bar} .td-turn-btn`);
  await waitSelected(page, 0, '取消本条后清空');
  check(
    '再次点击「取消本条」取消助手全部 14 块，按钮恢复「全选本条」',
    (await page.$eval(`${turn2Bar} .td-turn-btn`, (el) => el.textContent?.trim())) === '全选本条',
  );

  // 重新勾选：用户段 + 核心观点段 + 代码块 + 表格
  await clickBlockBody(page, userBlock);
  await clickBlockCheck(page, 'turn-2-block-2');
  await clickBlockCheck(page, 'turn-2-block-9');
  await clickBlockCheck(page, 'turn-2-block-11');
  await waitSelected(page, 4, '重新勾选后共 4 段');
  check('重新勾选 4 个片段（含用户提问）', true);

  // 内联批注（勾选后铅笔按钮才可用）
  await page.click('.td-controls[data-td-for="turn-2-block-9"] .td-annotate');
  await page.waitForSelector('.td-annotation-box textarea', { timeout: 3000 });
  const inlineBox = await page.$('.td-annotation-box textarea');
  await inlineBox!.type(CODE_ANNOTATION, { delay: 8 });
  await sleep(450);
  const inlineSynced = await getShadow(page);
  check(
    '内联批注实时同步到抽屉卡片',
    inlineSynced.cards.some((card) => card.id === 'turn-2-block-9' && card.annotation === CODE_ANNOTATION),
  );
  check('批注后浮窗进度标签仍显示选择中与已选段数', (await getShadow(page)).progress === '选择中 · 已选 4 段');
  check(
    '已批注段落的铅笔按钮带上 td-has-annotation',
    await page.$eval('.td-controls[data-td-for="turn-2-block-9"] .td-annotate', (el) => el.classList.contains('td-has-annotation')),
  );
  await page.click('.td-annotation-done');
  await waitUntil(async () => (await page.$('.td-annotation-box')) === null, '点击完成后批注框关闭');
  check('点击「完成」关闭内联批注框', true);

  // ------------------------------------------------------------ 持久化
  section('2. chrome.storage.local 持久化');
  await waitUntil(async () => {
    const all = await readStorage(popup);
    return (all['td:chatgpt:e2e-chatgpt-1']?.items.length ?? 0) === 4;
  }, 'storage 写入 td:chatgpt:e2e-chatgpt-1');
  {
    const all = await readStorage(popup);
    const keys = Object.keys(all).filter((k) => k.startsWith('td:'));
    const state = all['td:chatgpt:e2e-chatgpt-1'];
    check('存储 Key 为 td:chatgpt:e2e-chatgpt-1', Boolean(state), keys.join(', '));
    check('存储 platform / conversation_id / title 正确', state.platform === 'chatgpt' && state.conversation_id === 'e2e-chatgpt-1' && state.title === 'ThoughtDistill 设计讨论');
    check('存储 items 共 4 条且按勾选顺序', state.items.length === 4 && state.items.map((i) => i.id).join(',') === 'turn-1-block-1,turn-2-block-2,turn-2-block-9,turn-2-block-11');
    const codeItem = state.items.find((i) => i.id === 'turn-2-block-9');
    check(
      '代码块快照含 json 围栏且批注已持久化',
      codeItem?.type === 'code' && codeItem.content_md === '```json\n{\n  "key": "value"\n}\n```' && codeItem.annotation === CODE_ANNOTATION,
    );
    const tableItem = state.items.find((i) => i.id === 'turn-2-block-11');
    check('表格快照为 GFM 表格', Boolean(tableItem?.content_md.includes('| 模式 | 用途 |\n| --- | --- |')));
  }

  // ------------------------------------------------------------ 抽屉
  section('3. 悬浮球与预览抽屉');
  await page.screenshot({ path: join(docsDir, 'e2e-chatgpt.png') });
  await openDrawer(page);
  {
    const s = await getShadow(page);
    check('选择中点击「完成」：退出选择模式并打开抽屉、隐藏浮窗', s.drawerOpen && s.fabHidden && !s.selecting && !s.hintShown);
    check('抽屉统计：已选 4 段 / 1 条批注 / 共 15 个可选片段', s.selectedStat === '已选 4 段' && s.annotStat === '1 条批注' && s.totalStat === '当前对话共 15 个可选片段');
    check('抽屉标题显示平台与对话标题', s.convTitle === 'ChatGPT · ThoughtDistill 设计讨论');
    check('抽屉按对话顺序渲染 4 张卡片', s.cards.map((c) => c.id).join(',') === 'turn-1-block-1,turn-2-block-2,turn-2-block-9,turn-2-block-11');
    check('卡片元信息正确（第 2 轮 · AI · 代码块）', s.cards[2]?.meta === '第 2 轮 · AI · 代码块' && s.cards[2]?.index === '片段 3');
    check('卡片内容保留代码语言标识', s.cards[2]?.content.startsWith('```json'));
    check('卡片回显已保存批注', s.cards[2]?.annotation === CODE_ANNOTATION);
    check('导出按钮与发送任务按钮均可用', s.exportDisabled === false && s.sendDisabled === false);
    check('抽屉内选择模式开关文案为「开始选择段落」', s.selectToggleText === '开始选择段落');
  }

  // 抽屉内编辑批注（聚焦 Shadow DOM 内 textarea，用键盘输入）
  await page.evaluate(() => {
    const sr = document.getElementById('thought-distill-root')!.shadowRoot!;
    const ta = sr.querySelector<HTMLTextAreaElement>('textarea.card-annotation[data-id="turn-2-block-2"]')!;
    ta.focus();
    ta.select();
  });
  await page.keyboard.type(DRAWER_ANNOTATION, { delay: 15 });
  await sleep(600); // 250ms 输入防抖 + 200ms 保存防抖
  {
    const s = await getShadow(page);
    check('抽屉内编辑批注后统计变为 2 条批注', s.annotStat === '2 条批注' && s.cards[1]?.annotation === DRAWER_ANNOTATION);
    const all = await readStorage(popup);
    const item = all['td:chatgpt:e2e-chatgpt-1']?.items.find((i) => i.id === 'turn-2-block-2');
    check('抽屉批注已写入 chrome.storage.local', item?.annotation === DRAWER_ANNOTATION);
  }
  await page.screenshot({ path: join(docsDir, 'e2e-drawer.png') });

  // ------------------------------------------------------------ 导出
  section('4. 三种导出格式：下载、复制与发送任务');
  await shadowClick(page, '.export-btns .btn[data-action="download"][data-mode="clean"]');
  const cleanFile = await waitForDownload(dlChatgpt, /-clean\.md$/);
  await waitUntil(async () => (await getShadow(page)).toast.includes('已下载'), '下载 toast 出现');
  check('下载 Clean MD 文件名含标题与日期', /^ThoughtDistill 设计讨论-\d{4}-\d{2}-\d{2}-clean\.md$/.test(cleanFile.file.split(/[\\/]/).pop() ?? ''), cleanFile.file);
  {
    const md = cleanFile.content;
    check('Clean MD 以 # 标题开头', md.startsWith('# ThoughtDistill 设计讨论\n'));
    check('Clean MD 包含用户提问与核心观点段落', md.includes('请帮我梳理 ThoughtDistill 的核心设计') && md.includes('核心观点：将**批注**同时作为人类备忘'));
    check('Clean MD 批注以「> **批注**：」引用块紧跟对应段落', md.includes(`${DRAWER_ANNOTATION}\n`) && md.includes('> **批注**：作为总论点') && md.includes('> **批注**：保留完整 JSON，不要改写字段与缩进'));
    check('Clean MD 代码块保留 json 语言标识', md.includes('```json\n{\n  "key": "value"\n}\n```'));
    check('Clean MD 表格为 GFM 表格', md.includes('| 模式 | 用途 |\n| --- | --- |\n| Clean MD | 纯净笔记 |\n| Agent Pack | 严格保真 |'));
    check('Clean MD 不含任何噪点文字', !/Copy code|\bCopy\b|\bShare\b|E=mc2|Σ/.test(md));
    check('Clean MD 只含所选片段（未选段落不出现）', !md.includes('筛选后仅占约 30%') && !md.includes('表格如下'));
  }

  await shadowClick(page, '.export-btns .btn[data-action="download"][data-mode="agent-pack"]');
  const packFile = await waitForDownload(dlChatgpt, /-agent-pack\.md$/);
  check('下载 Agent Pack 文件名含 -agent-pack.md', /-agent-pack\.md$/.test(packFile.file));
  {
    const md = packFile.content;
    check('Agent Pack 顶部注入 PRD §3 约束模板', md.startsWith('你是一位严谨的笔记整理助手。') && md.includes('【严格约束 - 违背即失败】') && md.includes('5. 输出格式：纯 Markdown 笔记，层级克制，适合直接存入本地知识库。'));
    check('Agent Pack 含来源平台 / 标题 / 链接', md.includes('来源平台：ChatGPT') && md.includes('对话标题：ThoughtDistill 设计讨论') && md.includes('对话链接：https://chatgpt.com/c/e2e-chatgpt-1'));
    check(
      'Agent Pack 片段标题与顺序严格符合模板',
      md.includes('### 片段 1（第 1 轮 · user · paragraph）\n请帮我梳理 ThoughtDistill 的核心设计') &&
        md.includes('### 片段 2（第 2 轮 · assistant · paragraph）\n核心观点：') &&
        md.includes('### 片段 3（第 2 轮 · assistant · code）\n```json') &&
        md.includes('### 片段 4（第 2 轮 · assistant · table）\n| 模式 | 用途 |'),
    );
    check('Agent Pack 批注写作「> **批注/指令**：」', md.includes('> **批注/指令**：保留完整 JSON，不要改写字段与缩进') && md.includes('> **批注/指令**：作为总论点'));
  }

  await shadowClick(page, '.export-btns .btn[data-action="download"][data-mode="json"]');
  const jsonFile = await waitForDownload(dlChatgpt, /\.json$/);
  check('下载 JSON 文件名以 .json 结尾且不含后缀标签', /^ThoughtDistill 设计讨论-\d{4}-\d{2}-\d{2}\.json$/.test(jsonFile.file.split(/[\\/]/).pop() ?? ''), jsonFile.file);
  {
    const payload = JSON.parse(jsonFile.content);
    check('JSON meta 字段完整且 conversation_id 为真实 ID', payload.meta.source === 'chatgpt' && payload.meta.conversation_id === 'e2e-chatgpt-1' && payload.meta.fidelity_mode === 'strict_extract' && payload.meta.title === 'ThoughtDistill 设计讨论' && payload.meta.url === 'https://chatgpt.com/c/e2e-chatgpt-1' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(payload.meta.exported_at));
    check('JSON items 共 4 条且字段齐全', payload.items.length === 4 && payload.items.every((i: Record<string, unknown>) => ['id', 'turn_index', 'role', 'type', 'content_md', 'annotation', 'selected_at'].every((k) => k in i)));
    check('JSON items 顺序与内容正确', payload.items.map((i: { id: string }) => i.id).join(',') === 'turn-1-block-1,turn-2-block-2,turn-2-block-9,turn-2-block-11' && payload.items[2].content_md.includes('```json') && payload.items[2].annotation === CODE_ANNOTATION && payload.items[1].annotation === DRAWER_ANNOTATION);
  }

  // 复制 JSON
  await shadowClick(page, '.export-btns .btn[data-action="copy"][data-mode="json"]');
  await waitUntil(async () => (await getShadow(page)).toast === '已复制 · 结构化 JSON', '复制成功 toast');
  check('点击复制出现「已复制 · 结构化 JSON」提示', true);
  {
    await page.bringToFront();
    const clip = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch (error) {
        return `__ERR__${String(error)}`;
      }
    });
    if (clip.startsWith('__ERR__')) {
      note(`无头模式下无法读取系统剪贴板，跳过剪贴板内容校验（${clip.slice(0, 80)}）`);
    } else {
      let ok = false;
      try {
        const parsed = JSON.parse(clip);
        ok = parsed.items?.length === 4 && parsed.meta?.conversation_id === 'e2e-chatgpt-1';
      } catch {
        ok = false;
      }
      check('剪贴板内容为完整的 4 条 JSON 导出', ok, clip.slice(0, 80));
    }
  }
  await shadowClick(page, '.export-btns .btn[data-action="copy"][data-mode="agent-pack"]');
  await waitUntil(async () => (await getShadow(page)).toast === '已复制 · Agent 任务包', '复制 Agent Pack toast');
  check('点击复制 Agent Pack 出现对应提示', true);

  // 发送任务到 WorkBuddy / DSH（监听可取消的 thoughtdistill:launch 事件并拦截，避免真正唤起桌面应用）
  await page.evaluate(() => {
    const w = window as unknown as { __tdOpened: string[] };
    w.__tdOpened = [];
    document.addEventListener('thoughtdistill:launch', (event) => {
      event.preventDefault();
      w.__tdOpened.push(document.documentElement.dataset.tdLastLaunch ?? '');
    });
  });
  await shadowClick(page, '.send-row button[data-target="workbuddy"]');
  await waitUntil(async () => (await getShadow(page)).toast.includes('已发送到 WorkBuddy'), 'WorkBuddy 发送 toast');
  {
    const opened = await page.evaluate(() => (window as unknown as { __tdOpened: string[] }).__tdOpened);
    const wbUrl = opened[0] ?? '';
    const prompt = wbUrl.includes('prompt=') ? decodeURIComponent(wbUrl.split('prompt=')[1]) : '';
    check(
      '发送到 WorkBuddy：打开 workbuddy-ai://task 深链预填任务（不传 model，使用默认模型）',
      opened.length === 1 && wbUrl.startsWith('workbuddy-ai://task?action=start&prompt=') && !/[?&]model=/.test(wbUrl),
      wbUrl.slice(0, 120),
    );
    check(
      'WorkBuddy 任务内容为完整 Agent Pack（严格约束 + 4 个片段 + 批注）',
      prompt.startsWith('你是一位严谨的笔记整理助手。') &&
        prompt.includes('【严格约束 - 违背即失败】') &&
        prompt.includes('### 片段 4（第 2 轮 · assistant · table）\n| 模式 | 用途 |') &&
        prompt.includes('> **批注/指令**：保留完整 JSON，不要改写字段与缩进'),
    );
  }
  await shadowClick(page, '.send-row button[data-target="dsh"]');
  // 测试里 thoughtdistill:launch 被 preventDefault 拦截（不真正唤起桌面端），因此走“未能唤起”降级提示；任务包仍应复制
  await waitUntil(async () => (await getShadow(page)).toast.includes('未能唤起 DSH'), 'DSH 发送 toast');
  {
    const opened = await page.evaluate(() => (window as unknown as { __tdOpened: string[] }).__tdOpened);
    check('发送到 DSH：先尝试唤起 dsh://open 聚焦窗口', opened[opened.length - 1] === 'dsh://open', JSON.stringify(opened.map((u) => u.slice(0, 40))));
    {
      const toast = (await getShadow(page)).toast;
      check('唤起被拦截时给出降级提示（任务包已复制，请手动粘贴执行）', toast.includes('已复制') && toast.includes('手动切换'), toast);
    }
    await page.bringToFront();
    const clip = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch (error) {
        return `__ERR__${String(error)}`;
      }
    });
    if (clip.startsWith('__ERR__')) {
      note('无头模式下无法读取剪贴板，跳过 DSH 任务包剪贴板内容校验');
    } else {
      check(
        '发送到 DSH 前已把完整 Agent Pack 复制到剪贴板',
        clip.startsWith('你是一位严谨的笔记整理助手。') && clip.includes('### 片段 1（第 1 轮 · user · paragraph）') && clip.includes('### 片段 4（第 2 轮 · assistant · table）'),
      );
    }
  }

  // 关闭抽屉
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => (await getShadow(page)).drawerOpen === false, '抽屉关闭');
  check('点击关闭按钮收起抽屉并恢复悬浮球', (await getShadow(page)).fabHidden === false);

  // ------------------------------------------------------------ 刷新恢复
  section('5. 刷新后恢复勾选、高亮与批注');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 4, '刷新后恢复 4 个高亮块');
  await waitUntil(async () => (await getShadow(page)).fab === '已选 4 段 · 2 批注', '刷新后悬浮球恢复');
  check('刷新后 4 个片段自动恢复高亮（默认仍不显示常驻控件）', (await page.$$('.td-block.td-selected')).length === 4 && !(await page.evaluate(() => document.documentElement.hasAttribute('data-td-selecting'))));
  check(
    '刷新后已批注代码块的铅笔按钮恢复高亮标记',
    await page.$eval('.td-controls[data-td-for="turn-2-block-9"] .td-annotate', (el) => el.classList.contains('td-has-annotation')),
  );
  {
    await openDrawer(page);
    const s = await getShadow(page);
    check('刷新后抽屉恢复 4 张卡片与 2 条批注内容', s.cards.length === 4 && s.cards[1]?.annotation === DRAWER_ANNOTATION && s.cards[2]?.annotation === CODE_ANNOTATION && s.annotStat === '2 条批注');
    await shadowClick(page, '.close-btn');
    await waitUntil(async () => (await getShadow(page)).drawerOpen === false, '抽屉关闭');
  }

  // ------------------------------------------------------------ SPA 隔离
  section('6. SPA 切换会话：状态隔离与恢复');
  await spaNavigate(page, '/c/e2e-chatgpt-2', CHATGPT_CONV_2_HTML);
  await waitUntil(async () => (await page.$$('.td-block')).length === 2 && (await page.$$('.td-mark.td-selected')).length === 0, '切到会话 2 后挂载 2 块且无选中');
  check('切换到另一个会话后只挂载新会话的 2 个内容块', (await page.$$('.td-check')).length === 2);
  check('新会话不继承旧会话的勾选（0 段 0 批注）', (await getShadow(page)).fab === '已选 0 段 · 0 批注');
  check('旧会话残留的批注框 / 高亮已全部清理', (await page.$$('.td-annotation-box')).length === 0 && (await page.$$('.td-mark.td-selected')).length === 0);
  check('抽屉标题随会话切换更新', (await getShadow(page)).convTitle === 'ChatGPT · 另一个会话');

  await clickBlockBody(page, '.td-block[data-td-role="assistant"]');
  await waitUntil(async () => {
    const all = await readStorage(popup);
    return all['td:chatgpt:e2e-chatgpt-2']?.items.length === 1 && all['td:chatgpt:e2e-chatgpt-1']?.items.length === 4;
  }, '两个会话的 storage 互不干扰');
  check('两个会话在 storage 中各自独立（4 段 / 1 段）', true);
  await exitSelecting(page);

  await spaNavigate(page, '/c/e2e-chatgpt-1', CHATGPT_HTML);
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 4 && (await getShadow(page)).fab === '已选 4 段 · 2 批注', '切回会话 1 完整恢复');
  check('切回原会话后 4 段勾选与 2 条批注完整恢复', (await page.$$('.td-check')).length === 15);
  check(
    '切回原会话后已批注段落标记恢复',
    await page.$eval('.td-controls[data-td-for="turn-2-block-9"] .td-annotate', (el) => el.classList.contains('td-has-annotation')),
  );

  // 清空（二次确认）在会话 2 上验证，保留会话 1 供 popup 统计
  await spaNavigate(page, '/c/e2e-chatgpt-2', CHATGPT_CONV_2_HTML);
  await waitUntil(async () => (await page.$$('.td-block')).length === 2 && (await page.$$('.td-mark.td-selected')).length === 1, '回到会话 2');
  await openDrawer(page);
  await shadowClick(page, '.clear-btn');
  await waitUntil(async () => (await getShadow(page)).clearLabel === '再点一次清空', '清空进入二次确认');
  check('点击「清空」先进入二次确认（文案变为「再点一次清空」）', (await page.$$('.td-mark.td-selected')).length === 1);
  await shadowClick(page, '.clear-btn');
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 0, '二次确认后清空');
  await waitUntil(async () => (await getShadow(page)).fab === '已选 0 段 · 0 批注', '清空后计数归零');
  {
    const s = await getShadow(page);
    check('二次确认后清空当前会话全部片段并显示空状态', s.emptyTitle === '还没有勾选任何段落' && s.cards.length === 0 && s.exportDisabled === true && s.sendDisabled === true && s.clearDisabled === true);
    check('清空后抽屉文案恢复为「清空」', s.clearLabel === '清空');
    await waitUntil(async () => {
      const all = await readStorage(popup);
      return (all['td:chatgpt:e2e-chatgpt-2']?.items.length ?? 0) === 0;
    }, '清空结果写入 storage');
    check('清空结果写入 storage（会话 2 items 为空）', true);
    const all = await readStorage(popup);
    check('清空会话 2 不影响会话 1 的数据', all['td:chatgpt:e2e-chatgpt-1']?.items.length === 4);
  }
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => (await getShadow(page)).drawerOpen === false, '抽屉关闭');

  // ============================================================ Gemini
  section('7. Gemini：注入、选择模式、勾选、批注、导出');
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlGemini, eventsEnabled: true });
  await page.goto('https://gemini.google.com/app/e2e-gemini-1', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-block')).length === 6, 'Gemini 挂载 6 个内容块');
  check('Gemini 注入 6 个复选框（用户 1 + 模型 5）', (await page.$$('.td-check')).length === 6);
  check('Gemini 悬浮球标题为「Gemini · Gemini 测试会话」', (await getShadow(page)).convTitle === 'Gemini · Gemini 测试会话');
  await ensureSelecting(page);
  {
    const barLayout = await page.evaluate(() => {
      const root = document.querySelector('.td-root[data-td-role="assistant"]')!;
      const bar = document.querySelector<HTMLElement>('.td-overlay .td-turn-actions[data-td-turn="2"]')!;
      const firstControls = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-1"]')!;
      const rootRect = root.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      const ctrlRect = firstControls.getBoundingClientRect();
      return {
        rootRight: Math.round(rootRect.right),
        barLeft: Math.round(barRect.left),
        barRight: Math.round(barRect.right),
        ctrlRight: Math.round(ctrlRect.right),
        viewport: document.documentElement.clientWidth,
      };
    });
    check(
      'Gemini 助手轮次「全选本条」与勾选控件错开排布，均落在右侧留白区不压正文',
      barLayout.barLeft >= barLayout.ctrlRight + 4 && barLayout.barLeft >= barLayout.rootRight + 4 && barLayout.barRight <= barLayout.viewport,
      JSON.stringify(barLayout),
    );
  }

  const geminiCode = '.td-block[data-td-block-id="turn-2-block-4"]';
  await clickBlockCheck(page, 'turn-2-block-4');
  await waitSelected(page, 1, 'Gemini 勾选代码块');
  check(
    'Gemini 代码块识别为 code 类型且高亮',
    await page.$eval(geminiCode, (el) => el.dataset.tdType === 'code' && el.classList.contains('td-selected')) &&
      (await page.$eval('.td-mark[data-td-for="turn-2-block-4"]', (el) => el.classList.contains('td-selected'))),
  );

  // 模型回复的「全选本条」
  const geminiBar = '.td-overlay .td-turn-actions[data-td-turn="2"]';
  await page.click(`${geminiBar} .td-turn-btn`);
  await waitSelected(page, 5, 'Gemini 全选本条 5 段');
  check('Gemini「全选本条」选中模型全部 5 块', (await page.$eval(`${geminiBar} .td-turn-count`, (el) => el.textContent?.trim())) === '5/5');
  await page.click(`${geminiBar} .td-turn-btn`);
  await waitSelected(page, 0, 'Gemini 取消本条');
  check('Gemini「取消本条」取消模型全部 5 块', true);
  await clickBlockCheck(page, 'turn-2-block-4');

  // 内联批注
  await page.click('.td-controls[data-td-for="turn-2-block-4"] .td-annotate');
  await page.waitForSelector('.td-annotation-box textarea', { timeout: 3000 });
  const geminiInline = await page.$('.td-annotation-box textarea');
  await geminiInline!.type(GEMINI_ANNOTATION, { delay: 8 });
  await sleep(450);
  await page.click('.td-annotation-done');
  await waitUntil(async () => (await page.$('.td-annotation-box')) === null, 'Gemini 批注框关闭');
  check('Gemini 内联批注并自动保存', (await getShadow(page)).progress === '选择中 · 已选 1 段');

  await page.screenshot({ path: join(docsDir, 'e2e-gemini.png') });
  await openDrawer(page);
  {
    const s = await getShadow(page);
    check('Gemini 抽屉卡片元信息与语言标识正确', s.cards.length === 1 && s.cards[0]?.meta === '第 2 轮 · AI · 代码块' && s.cards[0]?.content === '```python\ndef distill(text):\n    return text.strip()\n```');
    check('Gemini 抽屉统计正确（1 段 1 批注 共 6 个可选片段）', s.selectedStat === '已选 1 段' && s.annotStat === '1 条批注' && s.totalStat === '当前对话共 6 个可选片段');
  }
  await shadowClick(page, '.export-btns .btn[data-action="download"][data-mode="agent-pack"]');
  const geminiPack = await waitForDownload(dlGemini, /-agent-pack\.md$/);
  {
    const md = geminiPack.content;
    check(
      'Gemini Agent Pack 含平台 / 标题 / python 代码块 / 批注',
      md.includes('来源平台：Gemini') &&
        md.includes('对话标题：Gemini 测试会话') &&
        md.includes('### 片段 1（第 2 轮 · assistant · code）\n```python\ndef distill(text):\n    return text.strip()\n```\n\n> **批注/指令**：保留完整函数签名'),
    );
    check('Gemini Agent Pack 不含 Copy code / Share 噪点', !/Copy code|\bShare\b|\bCopy\b/.test(md));
  }
  await shadowClick(page, '.export-btns .btn[data-action="download"][data-mode="json"]');
  const geminiJson = await waitForDownload(dlGemini, /\.json$/);
  {
    const payload = JSON.parse(geminiJson.content);
    check('Gemini JSON meta.source 为 gemini 且 conversation_id 正确', payload.meta.source === 'gemini' && payload.meta.conversation_id === 'e2e-gemini-1' && payload.items.length === 1 && payload.items[0].annotation === GEMINI_ANNOTATION);
  }
  await page.screenshot({ path: join(docsDir, 'e2e-gemini-drawer.png') });
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => (await getShadow(page)).drawerOpen === false, 'Gemini 抽屉关闭');

  // 刷新恢复 + SPA 隔离
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 1 && (await getShadow(page)).fab === '已选 1 段 · 1 批注', 'Gemini 刷新恢复');
  check(
    'Gemini 刷新后恢复勾选与批注',
    await page.$eval('.td-controls[data-td-for="turn-2-block-4"] .td-annotate', (el) => el.classList.contains('td-has-annotation')),
  );

  await spaNavigate(page, '/app/e2e-gemini-2', GEMINI_CONV_2_HTML);
  await waitUntil(async () => (await page.$$('.td-block')).length === 2 && (await page.$$('.td-mark.td-selected')).length === 0, '切到 Gemini 会话 2');
  check(
    'Gemini SPA 切换会话后状态隔离（2 块 0 选中），标题缺失时用首条提问兜底',
    (await getShadow(page)).fab === '已选 0 段 · 0 批注' && (await getShadow(page)).convTitle === 'Gemini · 第二个 Gemini 会话的问题',
    (await getShadow(page)).convTitle,
  );
  await spaNavigate(page, '/app/e2e-gemini-1', GEMINI_HTML);
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 1 && (await getShadow(page)).fab === '已选 1 段 · 1 批注', '切回 Gemini 会话 1');
  check('Gemini 切回原会话后完整恢复', true);

  // ============================================================ popup
  section('8. popup 本地统计');
  await popup.reload({ waitUntil: 'domcontentloaded' });
  await shimPage(popup);
  await waitUntil(async () => (await popup.$eval('#stat-conversations', (el) => el.textContent?.trim())) !== '–', 'popup 渲染完成');
  {
    const stats = await popup.evaluate(() => ({
      conversations: document.getElementById('stat-conversations')?.textContent?.trim(),
      items: document.getElementById('stat-items')?.textContent?.trim(),
      annotations: document.getElementById('stat-annotations')?.textContent?.trim(),
      recent: Array.from(document.querySelectorAll('.recent-item')).map((row) => ({
        tag: row.querySelector('.recent-tag')?.textContent?.trim(),
        title: row.querySelector('.recent-title')?.textContent?.trim(),
        count: row.querySelector('.recent-count')?.textContent?.trim(),
      })),
    }));
    check('popup 统计：2 个会话 / 5 个片段 / 3 条批注', stats.conversations === '2' && stats.items === '5' && stats.annotations === '3', JSON.stringify(stats));
    check('popup 最近会话列表包含 ChatGPT 与 Gemini 两个平台', stats.recent.length === 2 && stats.recent.some((r) => r.tag === 'ChatGPT' && r.title === 'ThoughtDistill 设计讨论' && r.count === '4 段') && stats.recent.some((r) => r.tag === 'Gemini' && r.title === 'Gemini 测试会话' && r.count === '1 段'), JSON.stringify(stats.recent));
  }

  // ============================================================ pending 迁移
  section('9. 新对话 pending → 真实会话 ID 迁移');
  await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-block')).length === 15, '新对话页挂载 15 块');
  check('未生成会话 ID 时悬浮球标题取自页面标题', (await getShadow(page)).convTitle === 'ChatGPT · ThoughtDistill 设计讨论');
  await clickBlockCheck(page, 'turn-2-block-2');
  await waitUntil(async () => {
    const all = await readStorage(popup);
    return all['td:chatgpt:pending']?.items.length === 1;
  }, 'pending 状态写入 storage');
  check('勾选先写入 td:chatgpt:pending', true);
  await exitSelecting(page);
  await spaNavigate(page, '/c/e2e-chatgpt-new', CHATGPT_HTML);
  await waitUntil(async () => {
    const all = await readStorage(popup);
    return all['td:chatgpt:e2e-chatgpt-new']?.items.length === 1 && !all['td:chatgpt:pending'];
  }, 'pending 迁移到 td:chatgpt:e2e-chatgpt-new');
  check('拿到真实会话 ID 后 pending 自动迁移并删除旧 Key', true);
  await waitUntil(async () => (await page.$$('.td-mark.td-selected')).length === 1 && (await getShadow(page)).fab === '已选 1 段 · 0 批注', '迁移后 UI 保持选中');
  check('迁移后页面勾选状态保持不变', true);
  {
    const all = await readStorage(popup);
    const migrated = all['td:chatgpt:e2e-chatgpt-new'];
    check('迁移后的 storage conversation_id 为真实 ID', migrated?.conversation_id === 'e2e-chatgpt-new' && migrated?.items[0]?.id === 'turn-2-block-2');
  }
  {
    await openDrawer(page);
    await shadowClick(page, '.export-btns .btn[data-action="copy"][data-mode="json"]');
    await waitUntil(async () => (await getShadow(page)).toast === '已复制 · 结构化 JSON', '复制 JSON toast');
    await page.bringToFront();
    const clip = await page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch (error) {
        return `__ERR__${String(error)}`;
      }
    });
    if (clip.startsWith('__ERR__')) {
      note('无头模式下无法读取剪贴板，跳过迁移后导出的 conversation_id 校验');
    } else {
      const payload = JSON.parse(clip);
      check('迁移后导出的 JSON meta.conversation_id 为真实 ID', payload.meta?.conversation_id === 'e2e-chatgpt-new' && payload.items?.length === 1);
    }
    await shadowClick(page, '.close-btn');
    await waitUntil(async () => (await getShadow(page)).drawerOpen === false, '抽屉关闭');
  }

  // ============================================================ 细化选择夹具
  section('10. 细化选择：行块 / 多要点 / 嵌套列表 / 表格 / 相邻句不重叠');
  await page.goto('https://chatgpt.com/c/e2e-rich', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-check')).length === 14, '细化夹具挂载 14 个内容块');
  check('细化夹具注入 14 个复选框（用户 1 + 助手 13）', (await page.$$('.td-check')).length === 14);
  await ensureSelecting(page);

  // 1) 点击段落里第 2 行（第一点）中的 <strong>：只选中该行
  await page.click('.markdown > p strong');
  await waitSelected(page, 1, '点击第一点行块');
  check(
    '点击段落内某一行（含行内 strong）只选中该行块，不选中整段',
    (await page.$eval('.td-mark[data-td-for="turn-2-block-2"]', (el) => el.classList.contains('td-selected'))) &&
      (await page.$eval('.td-mark[data-td-for="turn-2-block-1"]', (el) => !el.classList.contains('td-selected'))) &&
      (await page.$eval('.td-mark[data-td-for="turn-2-block-3"]', (el) => !el.classList.contains('td-selected'))),
  );

  // 2) 点击第 3 行文字（第二点）：选中相邻的另一行
  await clickTextNode(page, '第二点：再写批注指令；');
  await waitSelected(page, 2, '点击第二点行块');
  check(
    '点击相邻句子（第二点）可单独选中，与第一点互不影响',
    await page.$eval('.td-mark[data-td-for="turn-2-block-3"]', (el) => el.classList.contains('td-selected')),
  );
  {
    const overlap = await page.evaluate(() => {
      const a = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-2"]')!.getBoundingClientRect();
      const b = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-3"]')!.getBoundingClientRect();
      const intersects = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return {
        intersects,
        a: { top: Math.round(a.top), bottom: Math.round(a.bottom), left: Math.round(a.left), right: Math.round(a.right) },
        b: { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) },
        viewport: document.documentElement.clientWidth,
      };
    });
    check('相邻两个句子的勾选控件不重叠', !overlap.intersects && overlap.a.right <= overlap.viewport && overlap.b.right <= overlap.viewport, JSON.stringify(overlap));
  }

  // 3) 相邻行块分别打开批注框：按顺序排列且不与控件重叠
  await page.click('.td-controls[data-td-for="turn-2-block-2"] .td-annotate');
  await page.waitForSelector('.td-annotation-box[data-td-for="turn-2-block-2"] textarea', { timeout: 3000 });
  await page.click('.td-controls[data-td-for="turn-2-block-3"] .td-annotate');
  await page.waitForSelector('.td-annotation-box[data-td-for="turn-2-block-3"] textarea', { timeout: 3000 });
  await sleep(120);
  {
    const info = await page.evaluate(() => {
      const p = document.querySelector<HTMLElement>('.markdown > p')!;
      const boxes = Array.from(document.querySelectorAll<HTMLElement>('.td-annotation-box'));
      const c2 = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-2"]')!.getBoundingClientRect();
      const c3 = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-3"]')!.getBoundingClientRect();
      const b1 = boxes[0]?.getBoundingClientRect();
      const b2 = boxes[1]?.getBoundingClientRect();
      const hit = (x: DOMRect, y: DOMRect): boolean => x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top;
      return {
        count: boxes.length,
        order: boxes.map((box) => box.dataset.tdFor).join(','),
        afterP: p.nextElementSibling?.getAttribute('data-td-for') === 'turn-2-block-2',
        boxesIntersect: Boolean(b1 && b2 && hit(b1, b2)),
        ctrlBoxOverlap: Boolean(b1 && (hit(c2, b1) || hit(c3, b1) || (b2 && (hit(c2, b2) || hit(c3, b2))))),
      };
    });
    check(
      '同一段落的两个行块批注框按顺序插在段落下方，互不覆盖',
      info.count === 2 && info.order === 'turn-2-block-2,turn-2-block-3' && info.afterP && !info.boxesIntersect,
      JSON.stringify(info),
    );
    check('相邻句子的勾选控件与批注框不重叠', !info.ctrlBoxOverlap, JSON.stringify(info));
  }
  await page.click('.td-annotation-box[data-td-for="turn-2-block-2"] .td-annotation-done');
  await page.click('.td-annotation-box[data-td-for="turn-2-block-3"] .td-annotation-done');
  await waitUntil(async () => (await page.$$('.td-annotation-box')).length === 0, '关闭两个批注框');

  // 4) 表格直接点击框选
  await page.evaluate(() => document.querySelector('table')?.scrollIntoView({ block: 'center' }));
  await sleep(80);
  await page.click('table td');
  await waitSelected(page, 3, '点击表格单元格选中表格块');
  check('直接点击表格即可框选（表格块有高亮与控件）', await page.$eval('.td-mark[data-td-for="turn-2-block-13"]', (el) => el.classList.contains('td-selected')));

  // 5) 多 div 要点、松散列表行、嵌套列表
  await page.click('.points > div:first-child');
  await waitSelected(page, 4, '点击多 div 要点 A');
  await clickTextNode(page, '补充说明一');
  await waitSelected(page, 5, '点击松散列表第 2 行');
  await clickTextNode(page, '子要点');
  await waitSelected(page, 6, '点击嵌套列表子要点');
  check(
    '多 div 要点 / 松散列表行 / 嵌套列表子要点均可单独选中',
    (await page.$eval('.td-mark[data-td-for="turn-2-block-5"]', (el) => el.classList.contains('td-selected'))) &&
      (await page.$eval('.td-mark[data-td-for="turn-2-block-8"]', (el) => el.classList.contains('td-selected'))) &&
      (await page.$eval('.td-mark[data-td-for="turn-2-block-11"]', (el) => el.classList.contains('td-selected'))),
  );

  // 6) 行块的覆盖层复选框同样可点（第三点）
  await clickBlockCheck(page, 'turn-2-block-4');
  await waitSelected(page, 7, '点击第三点行块复选框');
  await clickBlockCheck(page, 'turn-2-block-4', false);
  await waitSelected(page, 6, '取消第三点行块');

  await page.screenshot({ path: join(docsDir, 'e2e-rich.png') });

  // 7) 打开抽屉核对每个行块 / 表格的 Markdown 快照互不重复
  await openDrawer(page);
  await sleep(200);
  {
    const s = await getShadow(page);
    const byId = new Map(s.cards.map((card) => [card.id, card]));
    check(
      '抽屉按顺序展示 6 个细分片段（第 2、3、5、8、11、13 块）',
      s.cards.map((c) => c.id).join(',') === 'turn-2-block-2,turn-2-block-3,turn-2-block-5,turn-2-block-8,turn-2-block-11,turn-2-block-13',
      s.cards.map((c) => c.id).join(','),
    );
    check(
      '行块 Markdown 只含所选行（含加粗 / 列表前缀）',
      byId.get('turn-2-block-2')?.content === '第一点：先**框选**关键句；' &&
        byId.get('turn-2-block-3')?.content === '第二点：再写批注指令；' &&
        byId.get('turn-2-block-5')?.content === '要点 A：保留原句' &&
        byId.get('turn-2-block-8')?.content === '- 补充说明一' &&
        byId.get('turn-2-block-11')?.content === '- 子要点',
      JSON.stringify(s.cards.map((c) => [c.id, c.content])),
    );
    check('表格片段为 GFM 表格', Boolean(byId.get('turn-2-block-13')?.content.includes('| 列一 | 列二 |')));
    check('未选中的行（总览 / 第三点 / 普通要点）不出现在任何片段中', s.cards.every((c) => !c.content.includes('总览：') && !c.content.includes('第三点') && !c.content.includes('普通要点')));
  }
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => (await getShadow(page)).drawerOpen === false, '抽屉关闭');

  // ============================================================ 滚动跟随 + Trusted Types + 浮窗语义
  section('11. 滚动跟随（内部滚动容器 / window 滚动）、Trusted Types 与浮窗按钮语义');
  await page.goto('https://chatgpt.com/c/e2e-scroll', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  check('Trusted Types 页面（require-trusted-types-for）下扩展正常挂载 15 个复选框', (await page.$$('.td-check')).length === 15);

  // 浮窗语义拆分：空闲 = 统计胶囊（开合面板）+ 开始选择；选择中 = 进度标签 + 完成 + 取消
  {
    const idle = await getShadow(page);
    const idleDisp = await page.evaluate(() => {
      const sr = document.getElementById('thought-distill-root')!.shadowRoot!;
      const disp = (sel: string) => getComputedStyle(sr.querySelector(sel)!).display;
      return { panel: disp('.fab-panel'), start: disp('.fab-start'), progress: disp('.fab-progress'), done: disp('.fab-done'), cancel: disp('.fab-cancel') };
    });
    check(
      '空闲浮窗：只显示统计胶囊与「开始选择」，不显示进度 / 完成 / 取消',
      !idle.selecting && !idle.startDisabled && idle.fab === '已选 0 段 · 0 批注' &&
        idleDisp.panel !== 'none' && idleDisp.start !== 'none' && idleDisp.progress === 'none' && idleDisp.done === 'none' && idleDisp.cancel === 'none',
      JSON.stringify({ idle, idleDisp }),
    );
    const idleRects = await page.evaluate(() => {
      const sr = document.getElementById('thought-distill-root')!.shadowRoot!;
      const rect = (sel: string) => {
        const r = sr.querySelector(sel)!.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
      };
      return { start: rect('.fab-start'), panel: rect('.fab-panel'), vw: window.innerWidth, vh: window.innerHeight };
    });
    check(
      '空闲浮窗纵向堆叠：「开始选择」在统计胶囊上方且右对齐，不向正文横向延伸',
      idleRects.start.bottom <= idleRects.panel.top - 4 &&
        Math.abs(idleRects.start.right - idleRects.panel.right) <= 2 &&
        idleRects.panel.width < 220 &&
        idleRects.start.top >= 0 && idleRects.panel.bottom <= idleRects.vh && idleRects.panel.right <= idleRects.vw,
      JSON.stringify(idleRects),
    );
  }
  // 点击统计胶囊：直接打开面板，不会误入选择模式
  await shadowClick(page, '.fab');
  await waitUntil(async () => (await getShadow(page)).drawerOpen, '点击统计胶囊打开面板');
  check('空闲时点击统计胶囊直接打开面板（不改变选择模式）', !(await getShadow(page)).selecting);
  await sleep(420); // 等滑入动画结束，避免关闭按钮还在视口外
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => !(await getShadow(page)).drawerOpen, '关闭面板');
  await sleep(320);

  // 点击「开始选择」：进入选择模式，按钮切换为 进度 + 完成 + 取消
  await shadowClick(page, '.fab-start');
  await waitUntil(async () => (await getShadow(page)).selecting, '点击开始选择进入选择模式');
  {
    const s = await getShadow(page);
    const disp = await page.evaluate(() => {
      const sr = document.getElementById('thought-distill-root')!.shadowRoot!;
      const d = (sel: string) => getComputedStyle(sr.querySelector(sel)!).display;
      return { panel: d('.fab-panel'), start: d('.fab-start'), progress: d('.fab-progress'), done: d('.fab-done'), cancel: d('.fab-cancel') };
    });
    check(
      '选择中浮窗：统计胶囊 / 开始选择隐藏，进度标签 + 完成 + 取消三个独立控件可见',
      s.progress === '选择中 · 已选 0 段' && disp.panel === 'none' && disp.start === 'none' &&
        disp.progress !== 'none' && disp.done !== 'none' && disp.cancel !== 'none',
      JSON.stringify({ s, disp }),
    );
  }

  // 选中标题块（内部滚动容器里的第 1 个助手块）
  await clickBlockBody(page, 'h3');
  await waitSelected(page, 1, '选中内部滚动容器里的标题块');
  {
    const geom = await page.evaluate(() => {
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const controls = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-1"]')!;
      const overlay = document.querySelector<HTMLElement>('.td-overlay')!;
      const b = block.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      const c = controls.getBoundingClientRect();
      return {
        position: getComputedStyle(overlay).position,
        markDelta: Math.abs(m.top - (b.top - 1)),
        heightDelta: Math.abs(m.height - (b.height + 2)),
        controlsDelta: Math.abs(c.top - (b.top + 1)),
      };
    });
    check(
      '高亮框与控件使用 position:fixed 覆盖层并贴合正文（误差 ≤ 1.5px）',
      geom.position === 'fixed' && geom.markDelta <= 1.5 && geom.heightDelta <= 1.5 && geom.controlsDelta <= 1.5,
      JSON.stringify(geom),
    );
  }

  // 内部滚动容器滚动：高亮必须跟着正文走，而不是停在原位
  {
    const before = await page.evaluate(() => {
      const scroller = document.getElementById('scroller')!;
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const b = block.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      return { scrollTop: scroller.scrollTop, windowY: window.scrollY, blockTop: b.top, markTop: m.top, delta: Math.abs(m.top - (b.top - 1)) };
    });
    await page.evaluate(() => {
      const scroller = document.getElementById('scroller')!;
      scroller.scrollTop += 160;
    });
    await sleep(140);
    const after = await page.evaluate(() => {
      const scroller = document.getElementById('scroller')!;
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const controls = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-1"]')!;
      const b = block.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      const c = controls.getBoundingClientRect();
      return {
        scrollTop: scroller.scrollTop,
        windowY: window.scrollY,
        blockTop: b.top,
        markTop: m.top,
        delta: Math.abs(m.top - (b.top - 1)),
        controlsDelta: Math.abs(c.top - (b.top + 1)),
      };
    });
    check(
      '内部滚动容器滚动 160px 后高亮与控件跟随正文（不再悬浮在原位）',
      after.scrollTop === before.scrollTop + 160 && after.windowY === before.windowY &&
        after.blockTop < before.blockTop - 100 && after.delta <= 1.5 && after.controlsDelta <= 1.5,
      JSON.stringify({ before, after }),
    );
  }

  // window 滚动（页面整体滚动）同样跟随
  {
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(140);
    const before = await page.evaluate(() => {
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      return { blockTop: block.getBoundingClientRect().top, windowY: window.scrollY };
    });
    // 滚动 60px：标题块仍在视口内（不会被视口裁掉），用于验证 window 滚动跟随
    await page.evaluate(() => window.scrollTo(0, 60));
    await sleep(140);
    const after = await page.evaluate(() => {
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const b = block.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      return { blockTop: b.top, markTop: m.top, windowY: window.scrollY, delta: Math.abs(m.top - (b.top - 1)) };
    });
    check(
      'window 滚动 60px 后高亮仍贴合正文',
      after.windowY === 60 && Math.abs(after.blockTop - (before.blockTop - 60)) <= 1.5 && after.delta <= 1.5,
      JSON.stringify({ before, after }),
    );
    await page.evaluate(() => window.scrollTo(0, 0));
    await sleep(140);
  }

  // 滚出内部滚动容器可视区：高亮与控件自动隐藏，不会画到容器外（侧栏 / 顶栏）
  {
    await page.evaluate(() => {
      document.getElementById('scroller')!.scrollTop = 900;
    });
    await sleep(140);
    const hidden = await page.evaluate(() => {
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const controls = document.querySelector<HTMLElement>('.td-controls[data-td-for="turn-2-block-1"]')!;
      return { mark: getComputedStyle(mark).display, controls: getComputedStyle(controls).display };
    });
    check('滚出滚动容器可视区的高亮与控件自动隐藏（不悬浮到侧栏 / 顶栏）', hidden.mark === 'none' && hidden.controls === 'none', JSON.stringify(hidden));

    await page.evaluate(() => {
      document.getElementById('scroller')!.scrollTop = 0;
    });
    await sleep(140);
    const back = await page.evaluate(() => {
      const block = document.querySelector<HTMLElement>('.td-block[data-td-block-id="turn-2-block-1"]')!;
      const mark = document.querySelector<HTMLElement>('.td-mark[data-td-for="turn-2-block-1"]')!;
      const b = block.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      return { mark: getComputedStyle(mark).display, delta: Math.abs(m.top - (b.top - 1)) };
    });
    check('滚回可视区后高亮恢复并重新贴合正文', back.mark !== 'none' && back.delta <= 1.5, JSON.stringify(back));
  }

  // 取消：只退出选择模式，不打开面板，已选保留；完成：退出并打开面板
  await shadowClick(page, '.fab-cancel');
  await waitUntil(async () => !(await getShadow(page)).selecting, '点击取消退出选择模式');
  {
    const s = await getShadow(page);
    check('点击「取消」只退出选择模式：不打开面板，已选片段保留', !s.selecting && !s.drawerOpen && s.fab === '已选 1 段 · 0 批注', JSON.stringify(s));
  }
  await shadowClick(page, '.fab-start');
  await waitUntil(async () => (await getShadow(page)).selecting, '再次进入选择模式');
  await shadowClick(page, '.fab-done');
  await waitUntil(async () => (await getShadow(page)).drawerOpen, '点击完成打开面板');
  {
    const s = await getShadow(page);
    check('点击「完成」退出选择模式并打开面板，卡片正常渲染（Trusted Types 下无 innerHTML 依赖）', !s.selecting && s.drawerOpen && s.cards.length === 1 && s.cards[0]?.id === 'turn-2-block-1', JSON.stringify({ selecting: s.selecting, open: s.drawerOpen, cards: s.cards.map((c) => c.id) }));
  }
  await sleep(420);
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => !(await getShadow(page)).drawerOpen, '关闭面板');
  await sleep(320);

  // ============================================================ ChatGPT 2026 新布局
  section('12. ChatGPT 2026 新布局（Chat / Work：消息单元 / data-d-block / CodeMirror）');
  await page.goto('https://chatgpt.com/c/e2e-new-layout', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await waitUntil(async () => (await page.$$('.td-check')).length === 15, '新布局夹具挂载 15 个内容块');
  check(
    '新布局（无 data-message-author-role / conversation-turn）注入 15 个复选框',
    (await page.$$('.td-check')).length === 15 && (await page.$$('[data-message-author-role]')).length === 0,
  );
  await ensureSelecting(page);

  // 1) 点击 data-d-block 内的段落本体 → 只选中该段
  await page.evaluate(() => {
    document.querySelector('[data-markdown-text-style="assistant-message"] p')?.scrollIntoView({ block: 'center' });
  });
  await sleep(100);
  await clickTextNode(page, '今年共读完');
  await waitSelected(page, 1, '点击新布局段落本体');
  check(
    '点击 data-d-block 段落本体只选中该段（turn-2-block-1）',
    await page.$eval('.td-mark[data-td-for="turn-2-block-1"]', (el) => el.classList.contains('td-selected')),
  );

  // 2) 点击 CodeMirror 代码块 → 选中代码块
  await page.evaluate(() => document.querySelector('.cm-editor')?.scrollIntoView({ block: 'center' }));
  await sleep(100);
  await page.click('.cm-editor .cm-line');
  await waitSelected(page, 2, '点击 CodeMirror 代码块');
  check(
    '点击 CodeMirror 代码块选中代码块（turn-2-block-6）',
    await page.$eval('.td-mark[data-td-for="turn-2-block-6"]', (el) => el.classList.contains('td-selected')),
  );

  // 3) 点击表格单元格 → 选中表格块（新布局第二轮）
  await page.evaluate(() => document.querySelector('table')?.scrollIntoView({ block: 'center' }));
  await sleep(100);
  await page.click('table td');
  await waitSelected(page, 3, '点击新布局表格');
  check(
    '新布局表格可直接点击框选（turn-4-block-1）',
    await page.$eval('.td-mark[data-td-for="turn-4-block-1"]', (el) => el.classList.contains('td-selected')),
  );

  // 4) 抽屉里校验代码语言 / 表格 / 噪点清洗
  await openDrawer(page);
  await sleep(200);
  {
    const s = await getShadow(page);
    const byId = new Map(s.cards.map((card) => [card.id, card]));
    const code = byId.get('turn-2-block-6')?.content ?? '';
    check('CodeMirror 代码片段还原为带语言标识的 python 围栏代码', code === '```python\ndef read_books():\n    return 154\n```', JSON.stringify(code));
    check('新布局表格片段为 GFM 表格', (byId.get('turn-4-block-1')?.content ?? '').includes('| 年份 | 本数 |'));
    check(
      '抽屉片段不含 sr-only 角色标签 / Copy 按钮文字',
      s.cards.every((c) => !c.content.includes('You said') && !c.content.includes('ChatGPT said') && !c.content.includes('Copy')),
    );
    await page.screenshot({ path: join(docsDir, 'e2e-new-layout.png') });
  }
  await sleep(420);
  await shadowClick(page, '.close-btn');
  await waitUntil(async () => !(await getShadow(page)).drawerOpen, '关闭新布局抽屉');
  await sleep(320);

  // 5) 诊断摘要落盘（td:diag:last）：新布局 / 4 轮 / 15 块
  await popup.reload({ waitUntil: 'domcontentloaded' });
  await shimPage(popup);
  {
    const diag = await popup.evaluate(
      () =>
        new Promise<{ layout?: string; engineBlocks?: number; engineTurns?: number } | undefined>((resolveDiag) => {
          chrome.storage.local.get('td:diag:last', (all) => {
            resolveDiag(all['td:diag:last'] as { layout?: string; engineBlocks?: number; engineTurns?: number } | undefined);
          });
        }),
    );
    check(
      '扫描诊断写入 td:diag:last（layout=modern / turns=4 / blocks=15）',
      diag?.layout === 'modern' && diag?.engineTurns === 4 && diag?.engineBlocks === 15,
      JSON.stringify(diag),
    );
  }

  // ============================================================ 拖动选取
  section('13. 拖动选取：只选中拖过的文字（不选整段）');
  await page.goto('https://chatgpt.com/c/e2e-drag', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.td-overlay .td-check', { timeout: 8000 });
  await ensureSelecting(page);
  {
    const scrollToText = async (needle: string): Promise<void> => {
      await page.evaluate((text) => {
        const p = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((el) => (el.textContent ?? '').includes(text));
        p?.scrollIntoView({ block: 'center' });
      }, needle);
      await sleep(120);
    };
    const textRangePoint = async (needle: string): Promise<{ x1: number; x2: number; y: number } | null> =>
      page.evaluate((text) => {
        const p = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((el) => (el.textContent ?? '').includes(text));
        if (!p) return null;
        const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node) {
          const idx = (node.textContent ?? '').indexOf(text);
          if (idx >= 0) {
            const range = document.createRange();
            range.setStart(node, idx);
            range.setEnd(node, idx + text.length);
            const box = range.getBoundingClientRect();
            if (box.width > 0 && box.height > 0) {
              return { x1: box.left + 0.5, x2: box.right - 0.5, y: box.top + box.height / 2 };
            }
          }
          node = walker.nextNode();
        }
        return null;
      }, needle);
    const dragSelectText = async (needle: string): Promise<void> => {
      await scrollToText(needle);
      const pt = await textRangePoint(needle);
      if (!pt) throw new Error('找不到要拖选的文字：' + needle);
      await page.mouse.move(pt.x1, pt.y);
      await page.mouse.down();
      await page.mouse.move((pt.x1 + pt.x2) / 2, pt.y, { steps: 6 });
      await page.mouse.move(pt.x2, pt.y, { steps: 6 });
      await page.mouse.up();
      await sleep(280);
    };

    // 1) 拖动选中段落里的“仅占约 30%”
    await dragSelectText('仅占约 30%');
    await waitSelected(page, 1, '拖动后生成一条摘录');
    const markInfo = await page.evaluate(() => {
      const groups = Array.from(document.querySelectorAll<HTMLElement>('.td-range-group'));
      const rects = groups.flatMap((g) => Array.from(g.querySelectorAll<HTMLElement>('.td-range-rect')));
      const controls = Array.from(document.querySelectorAll<HTMLElement>('.td-overlay .td-controls')).filter((el) =>
        (el.dataset.tdFor ?? '').includes('::r'),
      );
      return {
        groups: groups.length,
        rects: rects.length,
        visible: rects.filter((r) => r.getBoundingClientRect().width > 1 && r.getBoundingClientRect().height > 1).length,
        controls: controls.length,
      };
    });
    check(
      '拖动摘录在覆盖层显示高亮（按行矩形）与独立控件',
      markInfo.groups === 1 && markInfo.rects >= 1 && markInfo.visible >= 1 && markInfo.controls === 1,
      JSON.stringify(markInfo),
    );
    {
      const s = await getShadow(page);
      const card = s.cards[0];
      check(
        '拖动只选中拖过的文字，而不是整个段落',
        Boolean(card) && card.id.includes('::r') && card.content.includes('仅占约 30%') && !card.content.includes('筛选后') && !card.content.includes('严格保真'),
        JSON.stringify(card),
      );
      check('抽屉卡片标记为「摘录」', (card?.meta ?? '').includes('摘录'), card?.meta);
      await page.screenshot({ path: join(docsDir, 'e2e-drag.png') });
    }

    // 2) 打开抽屉查看导出（Clean MD 只含拖选文字）
    await openDrawer(page);
    await sleep(200);
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDrag, eventsEnabled: true });
    await shadowClick(page, '.export-row button[data-action="download"][data-mode="clean"]');
    const cleanFile = await waitForDownload(dlDrag, /-clean.md$/);
    check('拖动摘录导出 Clean MD 只含拖选文字', cleanFile.content.includes('仅占约 30%') && !cleanFile.content.includes('筛选后') && !cleanFile.content.includes('严格保真'));
    await sleep(420);
    await shadowClick(page, '.close-btn');
    await waitUntil(async () => !(await getShadow(page)).drawerOpen, '关闭拖动摘录抽屉');
    await sleep(320);

    // 3) 整段已选时再拖动其中一部分：整段被替换为拖选部分
    await ensureSelecting(page);
    const blockId = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((el) => (el.textContent ?? '').startsWith('筛选后'));
      return p?.dataset.tdBlockId ?? '';
    });
    await clickTextNode(page, '筛选后');
    await waitSelected(page, 2, '点击整段（整段 + 已有摘录）');
    await dragSelectText('仅占约 30%');
    await waitSelected(page, 1, '拖动后整段被替换为拖选部分');
    const afterReplace = await getShadow(page);
    check(
      '整段已选时拖动其中一部分：整段替换为拖选部分',
      afterReplace.cards.length === 1 && afterReplace.cards[0].id.includes('::r') && !(await page.$eval('.td-mark[data-td-for="' + blockId + '"]', (el) => el.classList.contains('td-selected'))),
      JSON.stringify(afterReplace.cards),
    );
    await exitSelecting(page);
  }

  // ============================================================ 页面错误
  section('14. 运行时健康检查');
  check('全程无未捕获的页面脚本错误', pageErrors.length === 0, pageErrors.join(' | '));
} catch (error) {
  failures.push(`E2E 流程中断：${String(error)}`);
  console.error('\n[E2E 中断]', error);
} finally {
  await browser.close().catch(() => undefined);
  server.close();
  await sleep(200);
  try {
    rmSync(profileDir, { recursive: true, force: true });
    rmSync(downloadRoot, { recursive: true, force: true });
  } catch {
    // 临时目录清理失败不影响结果
  }
}

console.log(`\n============================================================`);
if (failures.length === 0) {
  console.log(`E2E 全部通过：${passed} 项断言${notes > 0 ? `（另有 ${notes} 条说明）` : ''}`);
  process.exit(0);
} else {
  console.log(`E2E 失败：${passed} 项通过，${failures.length} 项失败：`);
  for (const failure of failures) console.log(`  ✗ ${failure}`);
  process.exit(1);
}
