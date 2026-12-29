/**
 * 冒烟测试（jsdom）：不依赖真实浏览器，验证核心逻辑。
 * 运行：npm test
 *
 * 覆盖：
 * 1. ChatGPT 适配器：轮次/角色识别、内容块切分、噪点清洗、代码语言、公式保留；
 * 2. Gemini 适配器：自定义元素（user-query / model-response / code-block）解析；
 * 3. 导出引擎：Clean MD / Agent Pack（严格保真模板）/ JSON Schema；
 * 4. 状态持久化：刷新后恢复勾选与批注；SPA 切换会话状态隔离；新对话 pending → 真实 ID 迁移；
 * 5. 气泡级“全选本条 / 取消本条”。
 */
import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ChatGPTAdapter } from '../src/content/adapters/chatgpt';
import { GeminiAdapter } from '../src/content/adapters/gemini';
import { MarkdownBuilder } from '../src/content/core/markdown-builder';
import {
  SelectionEngine,
  WORKBUDDY_PROMPT_LIMIT,
  buildDshOpenUrl,
  buildWorkBuddyTaskUrl,
} from '../src/content/core/selection-engine';
import { FloatingDrawer, type DrawerView } from '../src/content/ui/floating-drawer';
import {
  CHATGPT_HTML,
  CHATGPT_CONV_2_HTML,
  CHATGPT_NEW_HTML,
  CHATGPT_RICH_HTML,
  GEMINI_HTML,
  GEMINI_CONV_2_HTML,
} from './fixtures';

// ============================================================ 环境模拟
const storageMap = new Map<string, unknown>();

function installChromeMock(): void {
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  (globalThis as unknown as Record<string, unknown>).chrome = {
    storage: {
      local: {
        async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
          if (keys === null) {
            const all: Record<string, unknown> = {};
            storageMap.forEach((value, key) => (all[key] = clone(value)));
            return all;
          }
          const list = typeof keys === 'string' ? [keys] : keys;
          const result: Record<string, unknown> = {};
          for (const key of list) {
            if (storageMap.has(key)) result[key] = clone(storageMap.get(key));
          }
          return result;
        },
        async set(items: Record<string, unknown>): Promise<void> {
          for (const [key, value] of Object.entries(items)) storageMap.set(key, clone(value));
        },
        async remove(keys: string | string[]): Promise<void> {
          const list = typeof keys === 'string' ? [keys] : keys;
          list.forEach((key) => storageMap.delete(key));
        },
      },
    },
  };
}

function setupDom(html: string, url: string): JSDOM {
  const dom = new JSDOM(html, { url, pretendToBeVisual: true });
  const w = dom.window as unknown as Record<string, unknown>;
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = w;
  g.document = w.document;
  g.location = w.location;
  g.Node = w.Node;
  g.Element = w.Element;
  g.HTMLElement = w.HTMLElement;
  g.MutationObserver = w.MutationObserver;
  g.getComputedStyle = w.getComputedStyle;
  g.requestAnimationFrame = w.requestAnimationFrame;
  Object.defineProperty(globalThis, 'navigator', { value: w.navigator, configurable: true });
  return dom;
}

interface FakeDrawer {
  view: DrawerView | null;
  lastOpts: { skipList?: boolean } | undefined;
  toasts: string[];
  synced: Array<[string, string]>;
  opened: number;
  closed: number;
}

function createFakeDrawer(): { drawer: FloatingDrawer; fake: FakeDrawer } {
  const fake: FakeDrawer = { view: null, lastOpts: undefined, toasts: [], synced: [], opened: 0, closed: 0 };
  const drawer = {
    setState(view: DrawerView, opts?: { skipList?: boolean }) {
      fake.view = view;
      fake.lastOpts = opts;
    },
    syncAnnotation(id: string, text: string) {
      fake.synced.push([id, text]);
    },
    toast(message: string) {
      fake.toasts.push(message);
    },
    open() {
      fake.opened += 1;
    },
    close() {
      fake.closed += 1;
    },
    toggle() {},
  } as unknown as FloatingDrawer;
  return { drawer, fake };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ✓ ${name}`);
    })
    .catch((error) => {
      console.error(`  ✗ ${name}`);
      throw error;
    });
}

// 测试夹具来自 scripts/fixtures.ts（与真实 Chrome E2E 测试共用）
// ============================================================ 测试主体
async function main(): Promise<void> {
  installChromeMock();

  console.log('\n[1] ChatGPT 适配器与 Markdown 转换');
  {
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    const adapter = new ChatGPTAdapter();
    const builder = new MarkdownBuilder(adapter);

    const turns = adapter.getTurns();
    assert.equal(turns.length, 2);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[0].turnIndex, 1);
    assert.equal(turns[1].role, 'assistant');
    assert.equal(turns[1].turnIndex, 2);
    assert.equal(adapter.getConversationId(), 'conv-chatgpt-1');
    assert.equal(adapter.getConversationTitle(), 'ThoughtDistill 设计讨论');

    const blocks = adapter.collectBlocks(turns[1]);
    const types = blocks.map((block) => block.type);
    assert.deepEqual(types, [
      'heading',
      'paragraph',
      'paragraph',
      'list_item',
      'list_item',
      'list_item',
      'list_item',
      'quote',
      'code',
      'paragraph',
      'table',
      'paragraph',
      'paragraph',
      'paragraph',
    ]);
    assert.equal(blocks.length, 14);
    assert.equal(blocks[0].id, 'turn-2-block-1');
    assert.equal(blocks[13].id, 'turn-2-block-14');

    const md = blocks.map((block) => builder.convertBlock(block));
    assert.equal(md[0], '### 核心设计');
    assert.equal(
      md[1],
      '核心观点：将**批注**同时作为人类备忘和 Agent 的 Prompt 输入，见 [设计说明](https://example.com/design) 与 `in-situ` 理念。',
    );
    assert.equal(md[2], '筛选后仅占约 30%，但需要保证*严格保真*。');
    assert.equal(md[3], '- 段落级勾选');
    assert.equal(md[4], '- 批注即指令');
    assert.equal(md[5], '1. 第一步');
    assert.equal(md[6], '2. 第二步');
    assert.equal(md[7], '> 不新增废话。');
    assert.equal(md[8], '```json\n{\n  "key": "value"\n}\n```');
    assert.equal(md[9], '表格如下：');
    assert.match(md[10], /\| 模式 \| 用途 \|\n\| --- \| --- \|\n\| Clean MD \| 纯净笔记 \|\n\| Agent Pack \| 严格保真 \|/);
    assert.equal(md[11], '公式：$E = mc^2$ 很重要。');
    assert.equal(md[12], '块级公式：');
    assert.equal(md[13], '$$\\sum_{i=1}^n i = \\frac{n(n+1)}{2}$$');

    // 噪点不得出现在任何转换结果里
    for (const text of md) {
      assert.ok(!/Copy code|Copy|E=mc2|Σ/.test(text), `噪点泄漏：${text}`);
    }

    // 用户提问：整段文本作为一个段落块
    const userBlocks = adapter.collectBlocks(turns[0]);
    assert.equal(userBlocks.length, 1);
    assert.equal(builder.convertBlock(userBlocks[0]), '请帮我梳理 ThoughtDistill 的核心设计，并给出一个 JSON 示例。');
    await check('轮次识别 / 14 个内容块切分 / 各类 Markdown 转换 / 噪点清洗 / 公式保留', () => undefined);
  }

  console.log('\n[2] Gemini 适配器与 Markdown 转换');
  {
    setupDom(GEMINI_HTML, 'https://gemini.google.com/app/gemini-conv-abc');
    const adapter = new GeminiAdapter();
    const builder = new MarkdownBuilder(adapter);

    const turns = adapter.getTurns();
    assert.equal(turns.length, 2);
    assert.equal(turns[0].role, 'user');
    assert.equal(turns[1].role, 'assistant');
    assert.equal(adapter.getConversationId(), 'gemini-conv-abc');
    assert.equal(adapter.getConversationTitle(), 'Gemini 测试会话');

    const userBlocks = adapter.collectBlocks(turns[0]);
    assert.equal(userBlocks.length, 1);
    assert.equal(builder.convertBlock(userBlocks[0]), '帮我总结要点');

    const blocks = adapter.collectBlocks(turns[1]);
    assert.deepEqual(
      blocks.map((block) => block.type),
      ['paragraph', 'list_item', 'list_item', 'code', 'table'],
    );
    const md = blocks.map((block) => builder.convertBlock(block));
    assert.equal(md[0], '要点一：**阅读即筛选**。');
    assert.equal(md[1], '- 先勾选');
    assert.equal(md[2], '- 再导出');
    assert.equal(md[3], '```python\ndef distill(text):\n    return text.strip()\n```');
    assert.match(md[4], /\| 项 \| 值 \|/);
    for (const text of md) assert.ok(!/Copy code|Copy|Share/.test(text), `噪点泄漏：${text}`);
    await check('user-query / model-response / message-content / code-block 解析与语言识别', () => undefined);
  }

  console.log('\n[3] 交互引擎：勾选、批注、三种导出格式');
  {
    storageMap.clear();
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    const adapter = new ChatGPTAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();

    // 挂载检查
    assert.equal(document.querySelectorAll('.td-block').length, 15);
    assert.equal(document.querySelectorAll('.td-check').length, 15);
    assert.equal(document.querySelectorAll('.td-turn-actions').length, 2);
    assert.equal(fake.view?.totalBlocks, 15);
    assert.equal(fake.view?.items.length, 0);

    // 勾选：用户提问 + 标题 + 代码块 + 表格
    engine.toggleBlock('turn-1-block-1');
    engine.toggleBlock('turn-2-block-1');
    engine.toggleBlock('turn-2-block-9');
    engine.toggleBlock('turn-2-block-11');
    assert.equal(fake.view?.items.length, 4);
    assert.deepEqual(
      fake.view?.items.map((item) => item.id),
      ['turn-1-block-1', 'turn-2-block-1', 'turn-2-block-9', 'turn-2-block-11'],
    );

    // 高亮与选中态（覆盖层渲染：高亮框 + 控件均挂在 .td-overlay 中）
    const heading = document.querySelector<HTMLElement>('h3')!;
    assert.ok(heading.classList.contains('td-selected'));
    assert.ok(document.querySelector('.td-mark[data-td-for="turn-2-block-1"]')?.classList.contains('td-selected'));
    assert.equal(
      document.querySelector('.td-controls[data-td-for="turn-2-block-1"] .td-check')?.getAttribute('aria-checked'),
      'true',
    );
    assert.ok(
      !document.querySelector('.td-controls[data-td-for="turn-2-block-1"] .td-annotate')?.classList.contains('td-hidden'),
    );
    // 默认不进入选择模式：页面无 data-td-selecting 标记
    assert.ok(!document.documentElement.hasAttribute('data-td-selecting'));

    // 批注
    engine.setAnnotation('turn-2-block-1', '作为总标题', 'inline');
    engine.setAnnotation('turn-2-block-9', '保留完整 JSON，不要改写', 'drawer');
    assert.equal(fake.view?.annotationCount, 2);
    assert.equal(fake.view?.items[1].annotation, '作为总标题');
    assert.deepEqual(fake.synced, [['turn-2-block-1', '作为总标题']]);

    // 内联批注框
    engine.openAnnotationBox('turn-2-block-1');
    const box = document.querySelector<HTMLElement>('.td-annotation-box[data-td-for="turn-2-block-1"]');
    assert.ok(box);
    assert.equal(box?.querySelector('textarea')?.value, '作为总标题');
    assert.equal(box?.previousElementSibling, heading);
    box?.querySelector<HTMLButtonElement>('.td-annotation-done')?.click();
    assert.equal(document.querySelectorAll('.td-annotation-box').length, 0);

    // ---- 模式 A：Clean MD
    const clean = engine.buildExport('clean');
    assert.ok(clean);
    assert.ok(clean!.text.startsWith('# ThoughtDistill 设计讨论\n\n'));
    assert.ok(clean!.text.includes('请帮我梳理 ThoughtDistill 的核心设计，并给出一个 JSON 示例。'));
    assert.ok(clean!.text.includes('### 核心设计\n\n> **批注**：作为总标题'));
    assert.ok(clean!.text.includes('```json\n{\n  "key": "value"\n}\n```\n\n> **批注**：保留完整 JSON，不要改写'));
    assert.ok(clean!.text.includes('| 模式 | 用途 |'));
    assert.ok(!/Copy code|全选本条|批注 \/ 给下游|data-td-ui/.test(clean!.text));
    assert.equal(clean!.filename, `ThoughtDistill 设计讨论-${today()}-clean.md`);

    // ---- 模式 B：Agent Pack
    const pack = engine.buildExport('agent-pack');
    assert.ok(pack);
    const text = pack!.text;
    assert.ok(text.startsWith('你是一位严谨的笔记整理助手。'));
    assert.ok(text.includes('【严格约束 - 违背即失败】'));
    assert.ok(text.includes('5. 输出格式：纯 Markdown 笔记，层级克制，适合直接存入本地知识库。'));
    assert.ok(text.includes('---\n来源平台：ChatGPT\n对话标题：ThoughtDistill 设计讨论\n对话链接：https://chatgpt.com/c/conv-chatgpt-1\n'));
    assert.ok(text.includes('### 片段 1（第 1 轮 · user · paragraph）\n请帮我梳理 ThoughtDistill 的核心设计，并给出一个 JSON 示例。'));
    assert.ok(text.includes('### 片段 2（第 2 轮 · assistant · heading）\n### 核心设计\n\n> **批注/指令**：作为总标题'));
    assert.ok(text.includes('### 片段 3（第 2 轮 · assistant · code）\n```json\n{\n  "key": "value"\n}\n```\n\n> **批注/指令**：保留完整 JSON，不要改写'));
    assert.ok(text.includes('### 片段 4（第 2 轮 · assistant · table）\n| 模式 | 用途 |'));
    // 片段 1 无批注 → 不应出现空的批注引用块
    assert.ok(!text.includes('### 片段 1（第 1 轮 · user · paragraph）\n请帮我梳理 ThoughtDistill 的核心设计，并给出一个 JSON 示例。\n\n>'));
    assert.equal(pack!.filename, `ThoughtDistill 设计讨论-${today()}-agent-pack.md`);

    // ---- 模式 C：JSON
    const json = engine.buildExport('json');
    assert.ok(json);
    const payload = JSON.parse(json!.text) as {
      meta: Record<string, unknown>;
      items: Array<Record<string, unknown>>;
    };
    assert.deepEqual(Object.keys(payload.meta), ['source', 'url', 'conversation_id', 'title', 'exported_at', 'fidelity_mode']);
    assert.equal(payload.meta.source, 'chatgpt');
    assert.equal(payload.meta.url, 'https://chatgpt.com/c/conv-chatgpt-1');
    assert.equal(payload.meta.conversation_id, 'conv-chatgpt-1');
    assert.equal(payload.meta.title, 'ThoughtDistill 设计讨论');
    assert.equal(payload.meta.fidelity_mode, 'strict_extract');
    assert.match(String(payload.meta.exported_at), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(payload.items.length, 4);
    assert.deepEqual(Object.keys(payload.items[0]), ['id', 'turn_index', 'role', 'type', 'content_md', 'annotation', 'selected_at']);
    assert.equal(payload.items[1].annotation, '作为总标题');
    assert.equal(payload.items[2].type, 'code');
    assert.equal(json!.filename, `ThoughtDistill 设计讨论-${today()}.json`);

    await check('挂载 15 个复选框 / 勾选排序 / 批注绑定 / Clean MD / Agent Pack / JSON Schema', () => undefined);

    // ---- 持久化：等待防抖保存后模拟刷新
    await sleep(350);
    const key = 'td:chatgpt:conv-chatgpt-1';
    assert.ok(storageMap.has(key), '应以 {platform}:{conversationId} 为 Key 保存');
    const stored = storageMap.get(key) as { items: unknown[]; title: string };
    assert.equal(stored.items.length, 4);
    assert.equal(stored.title, 'ThoughtDistill 设计讨论');

    // 模拟刷新：全新 DOM + 全新引擎（同一份 storage）
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    const adapter2 = new ChatGPTAdapter();
    const second = createFakeDrawer();
    const engine2 = new SelectionEngine({ adapter: adapter2, drawer: second.drawer });
    await engine2.init();
    assert.equal(second.fake.view?.items.length, 4);
    assert.equal(second.fake.view?.annotationCount, 2);
    assert.equal(second.fake.view?.items[1].annotation, '作为总标题');
    assert.ok(document.querySelector('h3')?.classList.contains('td-selected'));
    assert.ok(document.querySelector('.td-mark[data-td-for="turn-2-block-1"]')?.classList.contains('td-selected'));
    assert.equal(
      document.querySelector('.td-controls[data-td-for="turn-2-block-1"] .td-check')?.getAttribute('aria-checked'),
      'true',
    );
    assert.ok(
      document.querySelector('.td-controls[data-td-for="turn-2-block-1"] .td-annotate')?.classList.contains('td-has-annotation'),
    );
    assert.ok(
      !document.querySelector('.td-controls[data-td-for="turn-2-block-1"] .td-annotate')?.classList.contains('td-hidden'),
    );
    await check('刷新后自动恢复勾选高亮与批注', () => undefined);

    // ---- 气泡级“全选本条 / 取消本条”
    const turnBar2 = document.querySelectorAll<HTMLElement>('.td-turn-actions')[1];
    const turnBtn2 = turnBar2.querySelector<HTMLButtonElement>('.td-turn-btn')!;
    assert.equal(turnBtn2.textContent, '全选本条');
    turnBtn2.click();
    // 第 2 轮共 14 块，此前已选 3 块 → 全选后 14 块 + 用户块 1 = 15
    assert.equal(second.fake.view?.items.length, 15);
    assert.equal(turnBtn2.textContent, '取消本条');
    assert.equal(turnBar2.querySelector('.td-turn-count')?.textContent, '14/14');
    turnBtn2.click();
    assert.equal(second.fake.view?.items.length, 1);
    assert.equal(turnBtn2.textContent, '全选本条');
    assert.equal(turnBar2.querySelector('.td-turn-count')?.textContent, '');
    await check('“全选本条 / 取消本条”兜底操作', () => undefined);

    // ---- SPA 切换会话：状态隔离
    // 先重新勾选 2 个助手块并加批注（连同用户块共 3 段 / 2 条批注），再切换会话
    engine2.toggleBlock('turn-2-block-1');
    engine2.toggleBlock('turn-2-block-9');
    engine2.setAnnotation('turn-2-block-1', '总标题', 'inline');
    engine2.setAnnotation('turn-2-block-9', '保留 JSON', 'drawer');
    assert.equal(second.fake.view?.items.length, 3);
    assert.equal(second.fake.view?.annotationCount, 2);
    await sleep(350);
    (document.body as HTMLElement).innerHTML = CHATGPT_CONV_2_HTML.match(/<body>([\s\S]*)<\/body>/)![1];
    (window as unknown as { history: History }).history.pushState({}, '', '/c/conv-chatgpt-2');
    document.title = '另一个会话 - ChatGPT';
    await engine2.handleUrlChange(location.href, 'https://chatgpt.com/c/conv-chatgpt-1');

    assert.equal(second.fake.view?.items.length, 0, '切换会话后不应残留上一个会话的勾选');
    assert.equal(second.fake.view?.totalBlocks, 2);
    assert.equal(document.querySelectorAll('.td-annotation-box').length, 0);
    assert.equal(document.querySelectorAll('.td-selected').length, 0);
    assert.equal(second.fake.view?.conversationTitle, '另一个会话');

    // 在新会话勾选一段并等待保存
    engine2.toggleBlock('turn-2-block-1');
    assert.equal(second.fake.view?.items.length, 1);
    await sleep(350);
    assert.ok(storageMap.has('td:chatgpt:conv-chatgpt-2'));

    // 切回第一个会话 → 原来的 3 段与 2 条批注完整恢复，且不与第二个会话串数据
    (document.body as HTMLElement).innerHTML = CHATGPT_HTML.match(/<body>([\s\S]*)<\/body>/)![1];
    (window as unknown as { history: History }).history.pushState({}, '', '/c/conv-chatgpt-1');
    document.title = 'ThoughtDistill 设计讨论 - ChatGPT';
    await engine2.handleUrlChange(location.href, 'https://chatgpt.com/c/conv-chatgpt-2');
    assert.deepEqual(
      second.fake.view?.items.map((item) => item.id),
      ['turn-1-block-1', 'turn-2-block-1', 'turn-2-block-9'],
    );
    assert.equal(second.fake.view?.annotationCount, 2);
    assert.equal(second.fake.view?.items[1].annotation, '总标题');
    assert.equal(second.fake.view?.items[2].annotation, '保留 JSON');
    await check('SPA 切换会话：状态互不干扰、切回后完整恢复', () => undefined);

    // ---- 清空
    engine2.clearAll();
    assert.equal(second.fake.view?.items.length, 0);
    assert.equal(document.querySelectorAll('.td-selected').length, 0);
    await check('一键清空当前会话选择', () => undefined);
  }

  console.log('\n[4] 新对话 pending → 真实会话 ID 迁移');
  {
    storageMap.clear();
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/');
    const adapter = new ChatGPTAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    engine.toggleBlock('turn-2-block-1');
    engine.setAnnotation('turn-2-block-1', '待迁移的批注', 'inline');
    await sleep(350);
    assert.ok(storageMap.has('td:chatgpt:pending'));

    // URL 变为真实会话
    (window as unknown as { history: History }).history.pushState({}, '', '/c/conv-new-999');
    await engine.handleUrlChange(location.href, 'https://chatgpt.com/');
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].annotation, '待迁移的批注');
    await sleep(350);
    assert.ok(!storageMap.has('td:chatgpt:pending'), '迁移后应清理 pending 状态');
    assert.ok(storageMap.has('td:chatgpt:conv-new-999'));
    const json = engine.buildExport('json');
    assert.equal(JSON.parse(json!.text).meta.conversation_id, 'conv-new-999');
    await check('pending 状态迁移到真实会话 ID，导出 conversation_id 正确', () => undefined);
  }

  console.log('\n[5] Gemini 引擎端到端');
  {
    storageMap.clear();
    setupDom(GEMINI_HTML, 'https://gemini.google.com/app/gemini-conv-abc');
    const adapter = new GeminiAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    assert.equal(fake.view?.totalBlocks, 6);
    engine.toggleBlock('turn-2-block-4');
    engine.setAnnotation('turn-2-block-4', '示例代码', 'inline');
    const pack = engine.buildExport('agent-pack');
    assert.ok(pack);
    assert.ok(pack!.text.includes('来源平台：Gemini'));
    assert.ok(pack!.text.includes('对话标题：Gemini 测试会话'));
    assert.ok(pack!.text.includes('### 片段 1（第 2 轮 · assistant · code）\n```python\ndef distill(text):\n    return text.strip()\n```\n\n> **批注/指令**：示例代码'));
    const payload = JSON.parse(engine.buildExport('json')!.text);
    assert.equal(payload.meta.source, 'gemini');
    assert.equal(payload.meta.conversation_id, 'gemini-conv-abc');
    await check('Gemini 勾选代码块 → Agent Pack 含语言标识与批注 / JSON meta 正确', () => undefined);
  }

  console.log('\n[6] Shadow DOM 悬浮球与预览抽屉');
  {
    setupDom('<body></body>', 'https://chatgpt.com/c/drawer-test');
    const calls: string[] = [];
    const drawer = new FloatingDrawer({
      onRemove: (id) => calls.push(`remove:${id}`),
      onAnnotationChange: (id, text) => calls.push(`annotation:${id}:${text}`),
      onClear: () => calls.push('clear'),
      onCopy: (mode) => calls.push(`copy:${mode}`),
      onDownload: (mode) => calls.push(`download:${mode}`),
      onStartSelecting: () => calls.push('start-selecting'),
      onFinishSelecting: () => calls.push('finish-selecting'),
      onCancelSelecting: () => calls.push('cancel-selecting'),
      onToggleSelecting: () => calls.push('toggle-selecting'),
      onSendTask: (target) => calls.push(`send:${target}`),
      onCopyDiagnostics: () => calls.push('copy-diagnostics'),
    });
    const host = document.getElementById('thought-distill-root');
    assert.ok(host?.shadowRoot, '抽屉必须挂载在 Shadow DOM 中');
    const shadow = host!.shadowRoot!;
    const $ = <T extends Element>(selector: string): T => shadow.querySelector<T>(selector)!;

    const baseView: DrawerView = {
      platformLabel: 'ChatGPT',
      conversationTitle: '测试会话',
      items: [
        {
          id: 'turn-1-block-1',
          turn_index: 1,
          role: 'user',
          type: 'paragraph',
          content_md: '用户问题',
          annotation: '',
          selected_at: 1,
        },
        {
          id: 'turn-2-block-3',
          turn_index: 2,
          role: 'assistant',
          type: 'code',
          content_md: '```json\n{"a": 1}\n```',
          annotation: '保留 JSON',
          selected_at: 2,
        },
      ],
      annotationCount: 1,
      totalBlocks: 15,
      selecting: false,
    };

    drawer.setState(baseView);
    assert.equal($('.fab-text').textContent, '已选 2 段 · 1 批注');
    assert.equal($('.stat-selected').textContent, '已选 2 段');
    assert.equal($('.stat-annot').textContent, '1 条批注');
    assert.equal($('.conv-title').textContent, 'ChatGPT · 测试会话');
    assert.equal($('.stat-total').textContent, '当前对话共 15 个可选片段');
    assert.equal(shadow.querySelectorAll('.card').length, 2);
    assert.equal(shadow.querySelectorAll('.card')[0].querySelector('.card-index')?.textContent, '片段 1');
    assert.equal(shadow.querySelectorAll('.card')[0].querySelector('.card-meta')?.textContent, '第 1 轮 · 我 · 段落');
    assert.equal(shadow.querySelectorAll('.card')[1].querySelector('.card-meta')?.textContent, '第 2 轮 · AI · 代码块');
    assert.ok(shadow.querySelectorAll('.card')[1].querySelector('.card-content')?.classList.contains('is-code'));
    assert.equal((shadow.querySelectorAll('textarea.card-annotation')[1] as HTMLTextAreaElement).value, '保留 JSON');

    // 浮窗语义拆分：统计胶囊只负责开合面板；开始 / 完成 / 取消各自独立
    $<HTMLButtonElement>('.fab').click();
    assert.ok($('.drawer').classList.contains('is-open'), '点击统计胶囊打开面板');
    assert.ok($('.fab-wrap').classList.contains('is-hidden'));
    $<HTMLButtonElement>('.fab').click();
    assert.ok(!$('.drawer').classList.contains('is-open'), '再次点击统计胶囊收起面板');
    assert.ok(!$('.fab-wrap').classList.contains('is-hidden'));
    $<HTMLButtonElement>('.fab-start').click();
    $<HTMLButtonElement>('.fab-done').click();
    $<HTMLButtonElement>('.fab-cancel').click();
    assert.deepEqual(calls.slice(-3), ['start-selecting', 'finish-selecting', 'cancel-selecting']);

    // 选择模式开关
    $<HTMLButtonElement>('.select-toggle').click();
    assert.deepEqual(calls.slice(-1), ['toggle-selecting']);
    assert.equal($('.select-toggle-text').textContent, '开始选择段落');

    // 选择模式下的浮窗 / 提示条状态：进度标签 + 完成 + 取消
    drawer.setState({ ...baseView, selecting: true });
    assert.equal($('.fab-text').textContent, '已选 2 段 · 1 批注');
    assert.equal($('.fab-progress-text').textContent, '选择中 · 已选 2 段');
    assert.ok($('.fab-wrap').classList.contains('is-selecting'));
    assert.equal($('.select-toggle-text').textContent, '完成选择');
    assert.ok($('.select-toggle').classList.contains('is-active'));
    assert.ok($('.select-hint').classList.contains('is-show'));
    drawer.setState(baseView);
    assert.ok(!$('.select-hint').classList.contains('is-show'));
    assert.ok(!$('.fab-wrap').classList.contains('is-selecting'));

    // 打开 / 关闭（直接调用 open / close）
    drawer.open();
    assert.ok($('.drawer').classList.contains('is-open'));
    assert.ok($('.fab-wrap').classList.contains('is-hidden'));
    document.dispatchEvent(new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.ok(!$('.drawer').classList.contains('is-open'));
    assert.ok(!$('.fab-wrap').classList.contains('is-hidden'));

    // 移除
    $<HTMLButtonElement>('.card-remove').click();
    assert.deepEqual(calls, [
      'start-selecting',
      'finish-selecting',
      'cancel-selecting',
      'toggle-selecting',
      'remove:turn-1-block-1',
    ]);

    // 抽屉内编辑批注（防抖 250ms）
    const textarea = shadow.querySelectorAll('textarea.card-annotation')[1] as HTMLTextAreaElement;
    textarea.value = '新的批注';
    textarea.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }));
    await sleep(320);
    assert.ok(calls.includes('annotation:turn-2-block-3:新的批注'), '抽屉批注输入应防抖回调');

    // 内联批注同步到卡片
    drawer.syncAnnotation('turn-2-block-3', '来自内联框的批注');
    assert.equal(textarea.value, '来自内联框的批注');

    // 导出按钮转发
    $<HTMLButtonElement>('button[data-action="copy"][data-mode="clean"]').click();
    $<HTMLButtonElement>('button[data-action="download"][data-mode="agent-pack"]').click();
    $<HTMLButtonElement>('button[data-action="copy"][data-mode="json"]').click();
    assert.deepEqual(calls.slice(-3), ['copy:clean', 'download:agent-pack', 'copy:json']);

    // 发送任务按钮转发
    $<HTMLButtonElement>('.send-row button[data-target="workbuddy"]').click();
    $<HTMLButtonElement>('.send-row button[data-target="dsh"]').click();
    assert.deepEqual(calls.slice(-2), ['send:workbuddy', 'send:dsh']);

    // 清空需二次确认
    const clearBtn = $<HTMLButtonElement>('.clear-btn');
    clearBtn.click();
    assert.equal(clearBtn.textContent, '再点一次清空');
    assert.ok(!calls.includes('clear'));
    clearBtn.click();
    assert.ok(calls.includes('clear'));
    assert.equal(clearBtn.textContent, '清空');

    // 空状态
    drawer.setState({ ...baseView, items: [], annotationCount: 0 });
    assert.equal($('.fab-text').textContent, '已选 0 段 · 0 批注');
    assert.ok(shadow.querySelector('.empty'));
    assert.ok(clearBtn.disabled);
    shadow.querySelectorAll<HTMLButtonElement>('.export-btns .btn').forEach((button) => {
      assert.ok(button.disabled, '无选中片段时导出按钮应禁用');
    });
    shadow.querySelectorAll<HTMLButtonElement>('.send-row .btn').forEach((button) => {
      assert.ok(button.disabled, '无选中片段时发送任务按钮应禁用');
    });
    assert.ok(!shadow.querySelector('.diag-box'), '识别到内容块时不显示诊断入口');

    // 未识别到任何内容块：禁用“开始选择”，空状态给出诊断入口
    drawer.setState({ ...baseView, items: [], annotationCount: 0, totalBlocks: 0 });
    assert.ok($('.fab-start').disabled, '未识别到内容块时禁用开始选择');
    assert.ok($('.diag-box'), '未识别到内容块时显示诊断入口');
    $<HTMLButtonElement>('.diag-btn').click();
    assert.deepEqual(calls.slice(-1), ['copy-diagnostics']);
    await check('悬浮球统计 / 开始·完成·取消拆分 / 面板开合 / 卡片渲染 / 移除 / 批注防抖 / 导出转发 / 发送任务转发 / 二次确认清空 / 空状态诊断', () => undefined);
  }

  console.log('\n[7] popup 本地统计');
  {
    storageMap.clear();
    storageMap.set('td:chatgpt:conv-a', {
      platform: 'chatgpt',
      conversation_id: 'conv-a',
      title: '会话 A',
      url: 'https://chatgpt.com/c/conv-a',
      updated_at: 200,
      items: [
        { id: 'turn-1-block-1', turn_index: 1, role: 'user', type: 'paragraph', content_md: 'a', annotation: '批注 1', selected_at: 1 },
        { id: 'turn-2-block-1', turn_index: 2, role: 'assistant', type: 'paragraph', content_md: 'b', annotation: '', selected_at: 2 },
      ],
    });
    storageMap.set('td:gemini:gem-b', {
      platform: 'gemini',
      conversation_id: 'gem-b',
      title: '',
      url: 'https://gemini.google.com/app/gem-b',
      updated_at: 100,
      items: [{ id: 'turn-2-block-4', turn_index: 2, role: 'assistant', type: 'code', content_md: 'c', annotation: '批注 2', selected_at: 3 }],
    });
    storageMap.set('unrelated:key', { foo: 1 });

    const popupHtml = readFileSync(new URL('../src/popup/index.html', import.meta.url), 'utf8');
    setupDom(popupHtml, 'https://example.test/popup.html');
    await import('../src/popup/popup');
    await sleep(80);

    assert.equal(document.getElementById('stat-conversations')?.textContent, '2');
    assert.equal(document.getElementById('stat-items')?.textContent, '3');
    assert.equal(document.getElementById('stat-annotations')?.textContent, '2');
    const rows = Array.from(document.querySelectorAll('.recent-item'));
    assert.equal(rows.length, 2);
    assert.equal(rows[0].querySelector('.recent-tag')?.textContent, 'ChatGPT');
    assert.equal(rows[0].querySelector('.recent-title')?.textContent, '会话 A');
    assert.equal(rows[0].querySelector('.recent-count')?.textContent, '2 段');
    assert.equal(rows[1].querySelector('.recent-tag')?.textContent, 'Gemini');
    assert.equal(rows[1].querySelector('.recent-title')?.textContent, '未命名对话');
    await check('popup 读取 chrome.storage.local 统计会话 / 片段 / 批注并展示最近会话', () => undefined);
  }

  console.log('\n[8] 标题兜底剔除插件注入的 UI 文本');
  {
    storageMap.clear();
    // 该夹具没有 .conversation-title，document.title 为通用值 "Gemini"，只能走首条提问兜底
    setupDom(GEMINI_CONV_2_HTML, 'https://gemini.google.com/app/gemini-conv-2');
    const adapter = new GeminiAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    engine.handleDomChange(); // 重新扫描时容器里已挂载“全选本条”按钮
    assert.equal(document.querySelectorAll('.td-turn-actions').length, 2);
    assert.equal(adapter.getConversationTitle(), '第二个 Gemini 会话的问题');
    assert.equal(fake.view?.conversationTitle, '第二个 Gemini 会话的问题');
    await check('挂载「全选本条」后，标题兜底不包含注入的 UI 文本', () => undefined);
  }

  console.log('\n[9] 细化选择：多要点段落 / 松散列表 / 嵌套列表 / 表格');
  {
    storageMap.clear();
    setupDom(CHATGPT_RICH_HTML, 'https://chatgpt.com/c/conv-rich');
    const adapter = new ChatGPTAdapter();
    const builder = new MarkdownBuilder(adapter);
    const turns = adapter.getTurns();
    assert.equal(turns.length, 2);

    const blocks = adapter.collectBlocks(turns[1]);
    assert.equal(blocks.length, 13);
    const md = blocks.map((block) => builder.convertBlock(block));
    assert.deepEqual(md, [
      '总览：这段话下面用换行分了三个要点，需要能分别勾选。',
      '第一点：先**框选**关键句；',
      '第二点：再写批注指令；',
      '第三点：最后导出任务包。',
      '要点 A：保留原句',
      '要点 B：去掉套话',
      '- 松散要点一',
      '- 补充说明一',
      '- 普通要点',
      '- 父要点',
      '- 子要点',
      '相邻句一。相邻句二。',
      '| 列一 | 列二 |\n| --- | --- |\n| 甲 | 乙 |',
    ]);

    // 行块元信息
    assert.equal(blocks[0].lineIndex, 0);
    assert.equal(blocks[0].lineCount, 4);
    assert.equal(blocks[1].lineIndex, 1);
    assert.equal(blocks[3].lineIndex, 3);
    assert.equal(blocks[5].type, 'paragraph');
    assert.equal(blocks[5].lineIndex, undefined);
    assert.equal(blocks[6].type, 'list_item');
    assert.equal(blocks[6].lineIndex, 0);
    assert.equal(blocks[7].lineIndex, 1);
    assert.deepEqual(blocks[9].excludeChildIndexes, [1]);
    assert.equal(blocks[12].type, 'table');

    // 引擎：行块可单独勾选，导出互不重复，表格块同样挂载控件
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    assert.equal(fake.view?.totalBlocks, 14);
    assert.ok(document.querySelector('.td-controls[data-td-for="turn-2-block-13"] .td-check'));
    assert.ok(document.querySelector('.td-mark[data-td-for="turn-2-block-2"]'));

    engine.toggleBlock('turn-2-block-2');
    engine.toggleBlock('turn-2-block-3');
    engine.toggleBlock('turn-2-block-13');
    assert.equal(fake.view?.items.length, 3);
    const clean = engine.buildExport('clean')!;
    assert.ok(clean.text.includes('第一点：先**框选**关键句；\n\n第二点：再写批注指令；'));
    assert.ok(clean.text.includes('| 列一 | 列二 |'));
    assert.ok(!clean.text.includes('第三点'), '未选中的行不应出现在导出里');
    assert.ok(!clean.text.includes('总览：'), '未选中的行不应出现在导出里');

    // 同一元素拆出的两个行块：批注框按打开顺序依次排在段落之后，不互相覆盖
    engine.openAnnotationBox('turn-2-block-2');
    engine.openAnnotationBox('turn-2-block-3');
    const boxes = document.querySelectorAll<HTMLElement>('.td-annotation-box');
    assert.equal(boxes.length, 2);
    const firstP = document.querySelector<HTMLElement>('.markdown > p')!;
    assert.equal(firstP.nextElementSibling?.getAttribute('data-td-for'), 'turn-2-block-2');
    assert.equal(firstP.nextElementSibling?.nextElementSibling?.getAttribute('data-td-for'), 'turn-2-block-3');
    await check('一段话分点按行拆块 / 多 div 要点 / 松散与嵌套列表 / 表格控件 / 行块独立导出', () => undefined);
  }

  console.log('\n[10] 选择模式：点击浮窗启用，直接点击段落本体选中');
  {
    storageMap.clear();
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    const adapter = new ChatGPTAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    assert.ok(!document.documentElement.hasAttribute('data-td-selecting'));

    // 未开启选择模式时点击段落不选中
    document.querySelector<HTMLElement>('h3')!.click();
    assert.equal(fake.view?.items.length, 0);

    // 点击「开始选择」→ 进入选择模式（不打开抽屉，控件出现）
    engine.startSelecting();
    assert.ok(engine.isSelecting());
    assert.equal(document.documentElement.getAttribute('data-td-selecting'), 'true');
    assert.equal(fake.view?.selecting, true);
    assert.equal(fake.opened, 0);

    // 直接点击段落本体即选中 / 取消
    document.querySelector<HTMLElement>('h3')!.click();
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].id, 'turn-2-block-1');
    const blockquote = document.querySelector<HTMLElement>('blockquote')!;
    blockquote.click();
    assert.equal(fake.view?.items.length, 2);
    blockquote.click();
    assert.equal(fake.view?.items.length, 1);

    // 点击段落里的链接同样视为选取，不会触发跳转
    document.querySelector<HTMLElement>('.markdown a')!.click();
    assert.equal(fake.view?.items.length, 2);

    // 点击「完成」→ 退出选择模式并打开面板
    engine.finishSelecting();
    assert.ok(!engine.isSelecting());
    assert.ok(!document.documentElement.hasAttribute('data-td-selecting'));
    assert.equal(fake.opened, 1);

    // 点击「取消」→ 只退出选择模式，不打开面板，已选内容保留
    engine.startSelecting();
    assert.ok(engine.isSelecting());
    const countBeforeCancel = fake.view?.items.length ?? 0;
    engine.cancelSelecting();
    assert.ok(!engine.isSelecting());
    assert.equal(fake.opened, 1);
    assert.equal(fake.view?.items.length, countBeforeCancel);

    // 抽屉里的开关：开始选择会关闭抽屉；选择中再点视为完成；Esc 取消
    const closedBefore = fake.closed;
    engine.toggleSelecting();
    assert.ok(engine.isSelecting());
    assert.equal(fake.closed, closedBefore + 1);
    engine.toggleSelecting();
    assert.ok(!engine.isSelecting());
    assert.equal(fake.opened, 2);
    engine.startSelecting();
    document.dispatchEvent(
      new (window as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
      }),
    );
    assert.ok(!engine.isSelecting());
    assert.ok(!document.documentElement.hasAttribute('data-td-selecting'));
    assert.equal(fake.opened, 2, 'Esc 只取消选择，不打开面板');
    await check('默认无常驻控件 / 开始选择进入 / 点击段落本体选中 / 完成打开面板 / 取消仅退出 / Esc 退出', () => undefined);
  }

  console.log('\n[11] 直接发送任务到 WorkBuddy / DSH');
  {
    // URL 构造：默认模型（不带 model 参数）、8000 字截断、编码正确
    const url = buildWorkBuddyTaskUrl('你好 & 世界');
    assert.equal(url, `workbuddy-ai://task?action=start&prompt=${encodeURIComponent('你好 & 世界')}`);
    assert.ok(!/[?&]model=/.test(url));
    assert.ok(buildWorkBuddyTaskUrl('x', 'workbuddy').startsWith('workbuddy://task?action=start&prompt='));
    const long = 'a'.repeat(WORKBUDDY_PROMPT_LIMIT + 100);
    const longUrl = buildWorkBuddyTaskUrl(long);
    assert.equal(decodeURIComponent(longUrl.split('prompt=')[1]).length, WORKBUDDY_PROMPT_LIMIT);
    assert.equal(buildDshOpenUrl(), 'dsh://open');

    storageMap.clear();
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    (document as unknown as { hasFocus: () => boolean }).hasFocus = () => false;
    const opened: string[] = [];
    const win = window as unknown as { HTMLAnchorElement: typeof HTMLAnchorElement };
    const originalClick = win.HTMLAnchorElement.prototype.click;
    win.HTMLAnchorElement.prototype.click = function patched(this: HTMLAnchorElement) {
      if (this.href.startsWith('workbuddy') || this.href.startsWith('dsh')) {
        opened.push(this.href);
        return;
      }
      return originalClick.call(this);
    };
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
      configurable: true,
    });

    const adapter = new ChatGPTAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();

    // 空选择不发送
    await engine.sendTask('workbuddy');
    assert.equal(opened.length, 0);
    assert.ok(fake.toasts.includes('还没有勾选任何片段'));

    engine.toggleBlock('turn-1-block-1');
    engine.toggleBlock('turn-2-block-9');
    await engine.sendTask('workbuddy');
    assert.equal(opened.length, 1);
    assert.ok(opened[0].startsWith('workbuddy-ai://task?action=start&prompt='));
    const prompt = decodeURIComponent(opened[0].split('prompt=')[1]);
    assert.ok(prompt.startsWith('你是一位严谨的笔记整理助手。'));
    assert.ok(prompt.includes('### 片段 1（第 1 轮 · user · paragraph）'));
    assert.ok(prompt.includes('```json'));
    assert.ok(!/[?&]model=/.test(opened[0]), '不传 model 参数即使用默认模型');
    assert.ok(fake.toasts.some((text) => text.includes('已发送到 WorkBuddy')));

    await engine.sendTask('dsh');
    assert.equal(opened[opened.length - 1], 'dsh://open');
    assert.equal(copied[copied.length - 1], prompt, 'DSH 发送前应把完整 Agent Pack 复制到剪贴板');
    assert.ok(fake.toasts.some((text) => text.includes('已唤起 DSH 并复制 Agent 任务包')));

    // 协议唤起被拦截（openExternalUrl 返回 false）时给出降级提示，且仍复制任务包
    const launchListener = (event: Event): void => event.preventDefault();
    document.addEventListener('thoughtdistill:launch', launchListener);
    opened.length = 0;
    copied.length = 0;
    await engine.sendTask('dsh');
    assert.equal(opened.length, 0);
    assert.equal(copied[copied.length - 1], prompt);
    assert.ok(fake.toasts.some((text) => text.includes('未能唤起 DSH')));
    document.removeEventListener('thoughtdistill:launch', launchListener);

    // 超长任务包：WorkBuddy prompt 截断到 8000 字，完整包复制到剪贴板并提示
    const bigP = document.createElement('p');
    bigP.textContent = '长'.repeat(9000);
    document.querySelector('.markdown')!.appendChild(bigP);
    engine.handleDomChange();
    const assistantBlocks = adapter.collectBlocks(adapter.getTurns()[1]);
    const bigBlock = assistantBlocks[assistantBlocks.length - 1];
    engine.toggleBlock(bigBlock.id);
    opened.length = 0;
    copied.length = 0;
    await engine.sendTask('workbuddy');
    assert.equal(opened.length, 1);
    const truncatedPrompt = decodeURIComponent(opened[0].split('prompt=')[1]);
    assert.equal(truncatedPrompt.length, WORKBUDDY_PROMPT_LIMIT);
    assert.equal(copied.length, 1);
    assert.ok(copied[0].length > WORKBUDDY_PROMPT_LIMIT);
    assert.ok(fake.toasts.some((text) => text.includes('超出 8000 字已截断')));

    // 真实浏览器路径：execCommand 同步写入必须先于唤起 DSH（先唤起会失焦导致剪贴板写不进去）
    const events: string[] = [];
    (document as unknown as { execCommand: (cmd: string) => boolean }).execCommand = (cmd: string) => {
      const ta = document.querySelector('textarea[data-td-ui="true"]') as HTMLTextAreaElement | null;
      const fullPack = !!ta && ta.value.startsWith('你是一位严谨的笔记整理助手。') && ta.value.includes('长'.repeat(20));
      events.push(`copy:${cmd}:${fullPack}:opened=${opened.length}`);
      return true;
    };
    opened.length = 0;
    await engine.sendTask('dsh');
    assert.deepEqual(events, ['copy:copy:true:opened=0'], '应先同步写剪贴板，再唤起 dsh://open');
    assert.equal(opened.length, 1);
    assert.equal(opened[0], 'dsh://open');
    assert.ok(fake.toasts.some((text) => text.includes('已复制任务包') && text.includes('Ctrl+V')));
    // 焦点还原：textarea 已移除
    assert.equal(document.querySelector('textarea[data-td-ui="true"]'), null);
    await check('WorkBuddy 深链预填（默认模型）/ 超长截断并复制完整包 / DSH 先同步写剪贴板再唤起 + 唤起降级', () => undefined);
  }

  console.log('\n[12] ChatGPT 2026 新布局（Chat / Work：data-content-search-unit-key / data-d-block / CodeMirror）');
  {
    storageMap.clear();
    setupDom(CHATGPT_NEW_HTML, 'https://chatgpt.com/c/conv-new-layout');
    const adapter = new ChatGPTAdapter();
    const turns = adapter.getTurns();
    assert.equal(turns.length, 4, '两轮对话 = 2 条用户 + 2 条助手');
    assert.deepEqual(turns.map((turn) => turn.role), ['user', 'assistant', 'user', 'assistant']);
    assert.deepEqual(turns.map((turn) => turn.turnIndex), [1, 2, 3, 4]);

    // 用户消息：data-user-message-bubble 内的 <br> 分行拆成两个行块
    const userBlocks = adapter.collectBlocks(turns[0]);
    assert.equal(userBlocks.length, 2);
    assert.ok(userBlocks[0].type === 'paragraph' && userBlocks[0].lineIndex === 0);
    assert.ok(userBlocks[1].type === 'paragraph' && userBlocks[1].lineIndex === 1);

    // 助手消息：data-d-block 语义块（段落 / 标题 / 列表 / 代码 / 公式）
    const assistantBlocks = adapter.collectBlocks(turns[1]);
    assert.deepEqual(
      assistantBlocks.map((block) => block.type),
      ['paragraph', 'heading', 'paragraph', 'list_item', 'list_item', 'code', 'paragraph', 'paragraph', 'paragraph', 'paragraph'],
      JSON.stringify(assistantBlocks.map((block) => [block.id, block.type])),
    );

    const builder = new MarkdownBuilder(adapter);
    const md = assistantBlocks.map((block) => builder.convertBlock(block));
    assert.equal(md[0], '今年共读完 **154 本**书，超额完成三年计划。');
    assert.equal(md[1], '### 一、年度关键词');
    assert.equal(md[2], '关键词是「重拾」与公式 $a^2+b^2=c^2$。');
    assert.equal(md[3], '- 小说 60 本');
    assert.equal(md[4], '- 非虚构 94 本');
    assert.equal(md[5], '```python\ndef read_books():\n    return 154\n```', 'CodeMirror 代码块应还原为带语言标识的围栏代码');
    assert.equal(md[6], '$$E = mc^2$$');
    assert.equal(md[7], '补充：$\\alpha + \\beta$ 以及独立公式：');
    assert.equal(md[8], '$$x^2 + y^2$$');
    assert.equal(md[9], '结尾：*重拾阅读乐趣*。');
    assert.ok(md.every((text) => !text.includes('Copy') && !text.includes('ChatGPT said') && !text.includes('You said')));

    // 第二轮：表格与引用
    const tableBlocks = adapter.collectBlocks(turns[3]);
    assert.deepEqual(tableBlocks.map((block) => block.type), ['table', 'quote']);
    assert.ok(builder.convertBlock(tableBlocks[0]).includes('| 年份 | 本数 |'));
    assert.ok(builder.convertBlock(tableBlocks[1]).includes('> 阅读是重拾。'));

    // 诊断：识别为新布局，轮次数正确
    const diag = adapter.collectDiagnostics();
    assert.equal(diag.layout, 'modern');
    assert.equal(diag.turns, 4);

    // 引擎全流程：15 个块（2 + 10 + 1 + 2），选择 / 批注 / 导出 / 诊断落盘
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter: new ChatGPTAdapter(), drawer });
    await engine.init();
    assert.equal(fake.view?.totalBlocks, 15);
    engine.startSelecting();
    // 模拟直接点击新布局里的段落本体（p 位于 data-d-block 内）
    document.querySelector<HTMLElement>('[data-markdown-text-style="assistant-message"] p')!.click();
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].id, 'turn-2-block-1');
    assert.equal(fake.view?.items[0].content_md, '今年共读完 **154 本**书，超额完成三年计划。');
    // 点击 CodeMirror 代码块本体
    document.querySelector<HTMLElement>('.cm-editor')!.click();
    assert.ok(fake.view?.items.some((item) => item.id === 'turn-2-block-6' && item.type === 'code'));
    engine.setAnnotation('turn-2-block-6', '保留完整函数', 'drawer');
    engine.finishSelecting();
    assert.ok(fake.opened >= 1);
    await sleep(350);
    const saved = storageMap.get('td:chatgpt:conv-new-layout') as { items: Array<{ id: string; content_md: string; annotation: string }> } | undefined;
    assert.ok(saved && saved.items.length === 2);
    assert.equal(saved!.items.find((item) => item.id === 'turn-2-block-6')?.annotation, '保留完整函数');
    const diagStored = storageMap.get('td:diag:last') as { layout?: string; engineBlocks?: number; engineTurns?: number } | undefined;
    assert.ok(diagStored, '扫描诊断应写入 td:diag:last');
    assert.equal(diagStored!.layout, 'modern');
    assert.equal(diagStored!.engineBlocks, 15);
    assert.equal(diagStored!.engineTurns, 4);

    await check('新布局：单元/角色识别 / 行块拆分 / data-d-block 语义块 / CodeMirror 代码 / 公式 / 表格 / 点击选取 / 诊断落盘', () => undefined);
  }

  console.log('\n[13] 拖动选取：只选中拖过的文字（不选整段）');
  {
    const MouseEv = (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent;
    const dragOn = (el: Element, range: Range): void => {
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      const fire = (type: string, x: number): void => {
        el.dispatchEvent(new MouseEv(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 20 }));
      };
      fire('mousedown', 10);
      fire('mousemove', 80);
      fire('mouseup', 80);
    };

    storageMap.clear();
    setupDom(CHATGPT_HTML, 'https://chatgpt.com/c/conv-chatgpt-1');
    const adapter = new ChatGPTAdapter();
    const { drawer, fake } = createFakeDrawer();
    const engine = new SelectionEngine({ adapter, drawer });
    await engine.init();
    engine.startSelecting();

    const target = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((p) => p.textContent?.startsWith('筛选后'))!;
    const blockId = target.dataset.tdBlockId!;
    assert.ok(blockId, '目标段落应有块 id');
    const full = target.textContent!;
    const start = full.indexOf('仅占约 30%');
    const end = start + '仅占约 30%'.length;
    const firstText = target.firstChild as Text;
    const makeRange = (s: number, e: number): Range => {
      const range = document.createRange();
      range.setStart(firstText, s);
      range.setEnd(firstText, e);
      return range;
    };

    dragOn(target, makeRange(start, end));
    assert.equal(fake.view?.items.length, 1, '拖动后应只生成一条摘录');
    const rangeItem = fake.view!.items[0];
    assert.equal(rangeItem.id, `${blockId}::r${start}-${end}`);
    assert.equal(rangeItem.content_md, '仅占约 30%');
    assert.equal(rangeItem.type, 'paragraph');
    assert.equal(rangeItem.role, 'assistant');
    assert.equal(rangeItem.turn_index, 2);
    assert.equal(rangeItem.range_start, start);
    assert.equal(rangeItem.range_end, end);
    assert.equal(window.getSelection()?.rangeCount ?? 0, 0, '原生选区应已清除，由覆盖层高亮接管');
    assert.equal(document.querySelectorAll('.td-range-group').length, 1);
    assert.equal(document.querySelectorAll(`.td-controls[data-td-for="${rangeItem.id}"]`).length, 1);

    // 拖动结束后浏览器补发的 click 被忽略，不会误切整段
    target.dispatchEvent(new MouseEv('click', { bubbles: true, cancelable: true, button: 0, clientX: 80, clientY: 20 }));
    assert.equal(fake.view?.items.length, 1);
    assert.ok(!fake.view!.items.some((item) => item.id === blockId));

    // 导出只含拖选文字，不含整段其余内容
    const clean = engine.buildExport('clean')!;
    assert.ok(clean.text.includes('仅占约 30%'));
    assert.ok(!clean.text.includes('筛选后'));
    assert.ok(!clean.text.includes('严格保真'));

    // 批注写在摘录片段上，Agent Pack 带出
    engine.setAnnotation(rangeItem.id, '只保留数字结论', 'drawer');
    const pack = engine.buildExport('agent-pack')!;
    assert.ok(pack.text.includes('### 片段 1（第 2 轮 · assistant · paragraph）\n仅占约 30%'));
    assert.ok(pack.text.includes('> **批注/指令**：只保留数字结论'));

    // 整段已选时拖动其中一部分：整段被替换为拖选部分
    engine.removeItems([rangeItem.id]);
    engine.toggleBlock(blockId);
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].id, blockId);
    dragOn(target, makeRange(start, end));
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].id, `${blockId}::r${start}-${end}`);
    assert.ok(!fake.view!.items.some((item) => item.id === blockId));

    // 再次拖动重叠区间：旧摘录被新摘录替换
    const overlapStart = full.indexOf('30%，但需要');
    dragOn(target, makeRange(overlapStart, overlapStart + '30%，但需要'.length));
    assert.equal(fake.view?.items.length, 1);
    assert.equal(fake.view?.items[0].content_md, '30%，但需要');

    // 全选本条：整条选中并移除该轮部分摘录；再点取消本条清空
    document.querySelector<HTMLElement>('.td-turn-actions[data-td-turn="2"] .td-turn-btn')!.click();
    assert.ok(fake.view!.items.length >= 10);
    assert.ok(fake.view!.items.every((item) => !item.id.includes('::r')), '全选本条后不应残留部分摘录');
    assert.ok(fake.view!.items.every((item) => item.id.startsWith('turn-2-block-') && item.turn_index === 2));
    document.querySelector<HTMLElement>('.td-turn-actions[data-td-turn="2"] .td-turn-btn')!.click();
    assert.equal(fake.view?.items.length, 0);

    // 行块（<br> 分点）：拖动某一行中的一部分文字，只摘录该部分并归属对应行块
    storageMap.clear();
    setupDom(CHATGPT_RICH_HTML, 'https://chatgpt.com/c/conv-rich-1');
    const rich = createFakeDrawer();
    const richEngine = new SelectionEngine({ adapter: new ChatGPTAdapter(), drawer: rich.drawer });
    await richEngine.init();
    richEngine.startSelecting();
    const lineP = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((p) => p.textContent?.startsWith('总览'))!;
    const strong = lineP.querySelector('strong')!;
    const afterStrong = strong.nextSibling as Text;
    const lineRange = document.createRange();
    lineRange.setStart(strong.firstChild as Text, 0);
    lineRange.setEnd(afterStrong, 3);
    dragOn(lineP, lineRange);
    assert.equal(rich.fake.view?.items.length, 1);
    const lineItem = rich.fake.view!.items[0];
    const lineFull = lineP.textContent!;
    const lineStart = lineFull.indexOf('框选关键句');
    assert.equal(lineItem.content_md, '框选关键句');
    assert.equal(lineItem.id, `turn-2-block-2::r${lineStart}-${lineStart + 5}`, '应归属第一点所在的行块');
    richEngine.clearAll();

    // 跨块拖动：按块拆成多条摘录
    const points = Array.from(document.querySelectorAll<HTMLElement>('.points > div'));
    const crossRange = document.createRange();
    crossRange.setStart(points[0].firstChild as Text, 0);
    crossRange.setEnd(points[1].firstChild as Text, 4);
    dragOn(points[0], crossRange);
    assert.equal(rich.fake.view?.items.length, 2);
    assert.equal(rich.fake.view!.items[0].content_md, '要点 A：保留原句');
    assert.ok(rich.fake.view!.items[1].content_md.startsWith('要点 B'));
    richEngine.clearAll();

    // 双击选词：同样按部分摘录处理，不切换整段
    const adj = Array.from(document.querySelectorAll<HTMLElement>('.markdown p')).find((p) => p.textContent?.startsWith('相邻句一'))!;
    const adjText = adj.firstChild as Text;
    const wordRange = document.createRange();
    wordRange.setStart(adjText, 5);
    wordRange.setEnd(adjText, 9);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(wordRange);
    adj.dispatchEvent(new MouseEv('dblclick', { bubbles: true, cancelable: true, button: 0 }));
    assert.equal(rich.fake.view?.items.length, 1);
    assert.equal(rich.fake.view!.items[0].content_md, '相邻句二');
    assert.ok(rich.fake.view!.items[0].id.includes('::r'));

    // 移除摘录片段后覆盖层高亮与控件同步清理
    richEngine.removeItems([rich.fake.view!.items[0].id]);
    assert.equal(rich.fake.view?.items.length, 0);
    assert.equal(document.querySelectorAll('.td-range-group').length, 0);
    assert.equal(document.querySelectorAll('.td-controls[data-td-for*="::r"]').length, 0);

    await check('拖动选部分文字：只导出拖选内容 / 替换整段 / 重叠替换 / 行块归属 / 跨块拆分 / 双击选词 / 全选清理 / 移除清理', () => undefined);
  }

  console.log(`\n全部通过：${passed} 组断言。\n`);
}

function today(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

main().catch((error) => {
  console.error('\n冒烟测试失败：');
  console.error(error);
  process.exit(1);
});
