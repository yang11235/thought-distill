// 仅用于本地视觉自测：把真实的 SelectionEngine + FloatingDrawer 挂到模拟的 ChatGPT 页面上。
import '../../src/content/ui/styles.css';
import { ChatGPTAdapter } from '../../src/content/adapters/chatgpt';
import { SelectionEngine } from '../../src/content/core/selection-engine';
import { FloatingDrawer, type DrawerCallbacks } from '../../src/content/ui/floating-drawer';

const store = new Map<string, unknown>();
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
(globalThis as unknown as Record<string, unknown>).chrome = {
  storage: {
    local: {
      async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
        if (keys === null) {
          const all: Record<string, unknown> = {};
          store.forEach((value, key) => (all[key] = clone(value)));
          return all;
        }
        const list = typeof keys === 'string' ? [keys] : keys;
        const result: Record<string, unknown> = {};
        for (const key of list) if (store.has(key)) result[key] = clone(store.get(key));
        return result;
      },
      async set(items: Record<string, unknown>): Promise<void> {
        for (const [key, value] of Object.entries(items)) store.set(key, clone(value));
      },
      async remove(keys: string | string[]): Promise<void> {
        (typeof keys === 'string' ? [keys] : keys).forEach((key) => store.delete(key));
      },
    },
  },
};

async function main(): Promise<void> {
  let engine: SelectionEngine | null = null;
  const callbacks: DrawerCallbacks = {
    onRemove: (id) => engine?.removeItems([id]),
    onAnnotationChange: (id, text) => engine?.setAnnotation(id, text, 'drawer'),
    onClear: () => engine?.clearAll(),
    onCopy: (mode) => void engine?.copyMode(mode),
    onDownload: (mode) => engine?.downloadMode(mode),
  };
  const drawer = new FloatingDrawer(callbacks);
  engine = new SelectionEngine({ adapter: new ChatGPTAdapter(), drawer });
  await engine.init();

  const blocks = Array.from((engine as unknown as { blocks: Map<string, { id: string; element: HTMLElement; type: string }> }).blocks.values());
  const isAssistant = (element: HTMLElement): boolean => element.closest('[data-message-author-role="assistant"]') !== null;
  const pick = (needle: string, assistantOnly = false): string | undefined =>
    blocks.find((block) => (!assistantOnly || isAssistant(block.element)) && block.element.textContent?.includes(needle))?.id;

  // 勾选：用户提问 + 标题 + 核心观点段落 + 代码块 + 表格
  for (const needle of ['请帮我梳理', '核心设计', '核心观点', 'fidelity_mode', 'Agent Pack']) {
    const id = pick(needle, needle !== '请帮我梳理');
    if (id) engine.toggleBlock(id);
  }

  const heading = pick('核心设计', true);
  const code = pick('fidelity_mode', true);
  if (heading) {
    engine.setAnnotation(heading, '作为总标题', 'inline');
    engine.openAnnotationBox(heading);
  }
  if (code) engine.setAnnotation(code, '保留完整 JSON，不要改写字段与缩进', 'drawer');

  if (location.search.includes('page')) {
    // 仅页面视图：强制显示“全选本条”按钮，便于截图检查右侧留白区布局
    document.querySelectorAll<HTMLElement>('.td-turn-actions').forEach((bar) => {
      bar.style.opacity = '1';
    });
  } else {
    drawer.open();
  }
}

void main();
