/**
 * 页面变化监听：
 * - MutationObserver 监听对话容器变化（流式输出、切换会话重渲染、懒加载历史消息），300ms 防抖；
 * - 轮询 + popstate/hashchange 检测 SPA 路由变化（内容脚本运行在隔离世界，无法可靠劫持页面自身的 pushState）。
 * - 过滤掉本插件自身注入节点造成的变更，避免“挂载 → 触发监听 → 再扫描”的空转。
 */

export interface PageWatcherCallbacks {
  /** 页面 DOM 发生与正文相关的变更（已防抖） */
  onDomChange: () => void;
  /** 地址栏 URL 发生变化（SPA 切换会话 / 新建对话） */
  onUrlChange: (url: string, previousUrl: string) => void;
}

export function isThoughtDistillNode(node: Node): boolean {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!element) return false;
  return element.closest('[data-td-ui="true"]') !== null;
}

export class PageWatcher {
  private observer: MutationObserver | null = null;
  private debounceTimer: number | null = null;
  private urlTimer: number | null = null;
  private lastUrl = location.href;
  private readonly debounceMs: number;

  constructor(
    private readonly callbacks: PageWatcherCallbacks,
    debounceMs = 300,
  ) {
    this.debounceMs = debounceMs;
  }

  start(): void {
    if (this.observer) return;

    this.observer = new MutationObserver((records) => {
      if (records.some((record) => this.isRelevant(record))) this.schedule();
    });
    this.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    // SPA 路由：history.pushState 在页面主世界调用，隔离世界无法劫持，这里用轻量轮询 + 事件兜底
    this.urlTimer = window.setInterval(() => this.checkUrl(), 500);
    window.addEventListener('popstate', this.handleLocationEvent);
    window.addEventListener('hashchange', this.handleLocationEvent);
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.debounceTimer !== null) {
      window.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.urlTimer !== null) {
      window.clearInterval(this.urlTimer);
      this.urlTimer = null;
    }
    window.removeEventListener('popstate', this.handleLocationEvent);
    window.removeEventListener('hashchange', this.handleLocationEvent);
  }

  private readonly handleLocationEvent = (): void => {
    this.checkUrl();
  };

  private checkUrl(): void {
    const current = location.href;
    if (current === this.lastUrl) return;
    const previous = this.lastUrl;
    this.lastUrl = current;
    this.callbacks.onUrlChange(current, previous);
  }

  private schedule(): void {
    if (this.debounceTimer !== null) window.clearTimeout(this.debounceTimer);
    this.debounceTimer = window.setTimeout(() => {
      this.debounceTimer = null;
      this.callbacks.onDomChange();
    }, this.debounceMs);
  }

  private isRelevant(record: MutationRecord): boolean {
    if (isThoughtDistillNode(record.target)) return false;

    if (record.type === 'characterData') return true;

    let hostChanged = false;
    let ourNodeRemoved = false;
    record.addedNodes.forEach((node) => {
      if (!isThoughtDistillNode(node)) hostChanged = true;
    });
    record.removedNodes.forEach((node) => {
      if (isThoughtDistillNode(node)) ourNodeRemoved = true;
      else hostChanged = true;
    });
    // 宿主节点被删掉我们的控件（例如 React 重渲染）时需要重扫重挂；我们自己新增控件则不触发
    return hostChanged || ourNodeRemoved;
  }
}
