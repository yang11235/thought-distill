import './ui/styles.css';
import type { BaseAdapter } from './adapters/base';
import { ChatGPTAdapter } from './adapters/chatgpt';
import { GeminiAdapter } from './adapters/gemini';
import { PageWatcher } from './core/mutation-guard';
import { SelectionEngine } from './core/selection-engine';
import { FloatingDrawer, type DrawerCallbacks } from './ui/floating-drawer';

const GLOBAL_FLAG = '__THOUGHT_DISTILL_ACTIVE__';

/** 根据当前域名选择平台适配器；未适配站点直接退出（manifest 已限制匹配范围） */
function pickAdapter(): BaseAdapter | null {
  const host = location.hostname;
  if (host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || host === 'chat.openai.com') {
    return new ChatGPTAdapter();
  }
  if (host === 'gemini.google.com' || host.endsWith('.gemini.google.com')) {
    return new GeminiAdapter();
  }
  return null;
}

async function bootstrap(): Promise<void> {
  const globalWindow = window as unknown as Record<string, unknown>;
  if (globalWindow[GLOBAL_FLAG]) return;

  const adapter = pickAdapter();
  if (!adapter) return;
  globalWindow[GLOBAL_FLAG] = true;

  let engine: SelectionEngine | null = null;

  const callbacks: DrawerCallbacks = {
    onRemove: (id) => engine?.removeItems([id]),
    onAnnotationChange: (id, text) => engine?.setAnnotation(id, text, 'drawer'),
    onClear: () => engine?.clearAll(),
    onCopy: (mode) => {
      void engine?.copyMode(mode);
    },
    onDownload: (mode) => engine?.downloadMode(mode),
    onStartSelecting: () => engine?.startSelecting(),
    onFinishSelecting: () => engine?.finishSelecting(),
    onCancelSelecting: () => engine?.cancelSelecting(),
    onToggleSelecting: () => engine?.toggleSelecting(),
    onSendTask: (target) => {
      void engine?.sendTask(target);
    },
    onCopyDiagnostics: () => {
      void engine?.copyDiagnostics();
    },
  };

  const drawer = new FloatingDrawer(callbacks);
  engine = new SelectionEngine({ adapter, drawer });
  await engine.init();

  // DOM 变化（流式输出 / 重渲染 / 懒加载）与 SPA 会话切换
  const watcher = new PageWatcher({
    onDomChange: () => engine?.handleDomChange(),
    onUrlChange: (url, previousUrl) => {
      void engine?.handleUrlChange(url, previousUrl);
    },
  });
  watcher.start();
}

bootstrap().catch((error) => {
  console.warn('[采思] 初始化失败：', error);
});
