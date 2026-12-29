import { isRangeItem } from '../../types';
import type {
  BlockDescriptor,
  ConversationState,
  ExportMeta,
  ExportMode,
  SelectedItem,
  TurnDescriptor,
} from '../../types';
import { getLineRanges, lineClientRects, lineIndexAtPoint, type BaseAdapter } from '../adapters/base';
import type { FloatingDrawer, DrawerView } from '../ui/floating-drawer';
import { MarkdownBuilder } from './markdown-builder';
import { SelectionStorage, sortItems } from './storage';

/** 新对话尚未生成会话 ID 时使用的临时 Key，拿到真实 ID 后迁移 */
export const PENDING_CONVERSATION_ID = 'pending';

/** WorkBuddy 任务深链的 prompt 参数上限（超出会被宿主截断） */
export const WORKBUDDY_PROMPT_LIMIT = 8000;

const SAVE_DEBOUNCE_MS = 200;
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 用 DOM API 构造铅笔图标（不使用 innerHTML：ChatGPT 等开启 Trusted Types 的页面会拒绝字符串 HTML 赋值）。
 */
function createPencilIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const path1 = document.createElementNS(SVG_NS, 'path');
  path1.setAttribute('d', 'M12 20h9');
  const path2 = document.createElementNS(SVG_NS, 'path');
  path2.setAttribute('d', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z');
  svg.append(path1, path2);
  return svg;
}

const MODE_LABELS: Record<ExportMode, string> = {
  clean: '纯净笔记 Clean MD',
  'agent-pack': 'Agent 任务包',
  json: '结构化 JSON',
};

const MODE_MIME: Record<ExportMode, string> = {
  clean: 'text/markdown;charset=utf-8',
  'agent-pack': 'text/markdown;charset=utf-8',
  json: 'application/json;charset=utf-8',
};

/** 控件行在留白区占用的宽度（勾选 + 批注两个按钮 + 间距），用于让“全选本条”错开 */
const CONTROL_ROW_WIDTH = 50;
const CONTROL_ROW_HEIGHT = 24;
const TURN_BAR_WIDTH_FALLBACK = 96;
const TURN_BAR_HEIGHT_FALLBACK = 24;

export type TaskTarget = 'workbuddy' | 'dsh';
export type WorkBuddyScheme = 'workbuddy-ai' | 'workbuddy';

export interface ExportBundle {
  text: string;
  filename: string;
  mime: string;
}

export interface EngineOptions {
  adapter: BaseAdapter;
  drawer: FloatingDrawer;
  storage?: SelectionStorage;
}

interface LayoutRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * 构造 WorkBuddy 任务深链：`{scheme}://task?action=start&prompt=...`
 * - 不传 `model` 参数即使用 WorkBuddy 当前默认模型；
 * - `prompt` 超过 8000 字符时按宿主规则截断（调用方负责提示 / 复制完整内容）。
 */
export function buildWorkBuddyTaskUrl(text: string, scheme: WorkBuddyScheme = 'workbuddy-ai'): string {
  const prompt = text.length > WORKBUDDY_PROMPT_LIMIT ? text.slice(0, WORKBUDDY_PROMPT_LIMIT) : text;
  return `${scheme}://task?action=start&prompt=${encodeURIComponent(prompt)}`;
}

/** DSH（DeepSeek Harness）只支持 `dsh://open` 聚焦主窗口，不支持携带任务内容 */
export function buildDshOpenUrl(): string {
  return 'dsh://open';
}

/**
 * 通过隐藏 `<a>` 触发外部协议（纯本地，不发起网络请求）。
 * 触发前派发可取消的 `thoughtdistill:launch` 事件（并把目标 URL 写入 `html[data-td-last-launch]`），
 * 便于宿主页面 / 自动化测试拦截外部协议唤起；返回是否真正发起了唤起。
 */
export function openExternalUrl(url: string): boolean {
  document.documentElement.dataset.tdLastLaunch = url;
  // 用文档所在 realm 的 CustomEvent 构造器（jsdom / iframe 下全局构造器与 document 不同源会抛 TypeError）
  const EventCtor = document.defaultView?.CustomEvent ?? CustomEvent;
  const allowed = document.dispatchEvent(
    new EventCtor('thoughtdistill:launch', { detail: { url }, bubbles: true, cancelable: true }),
  );
  if (!allowed) return false;
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.style.display = 'none';
  anchor.dataset.tdUi = 'true';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  return true;
}

/**
 * 核心交互引擎：
 * - 扫描页面 → 在独立覆盖层（`.td-overlay`）渲染高亮框、勾选框 / 批注按钮 / 全选本条；
 * - 选择模式：默认不显示任何常驻控件，点击浮窗开启后直接点击段落 / 句子即可选取；
 * - 管理勾选状态、批注、持久化（按会话隔离）；
 * - 响应 SPA 会话切换（卸载旧 UI、加载新会话状态）；
 * - 生成并复制 / 下载三种导出格式，或直接发送任务到 WorkBuddy / DSH。
 */
export class SelectionEngine {
  private readonly adapter: BaseAdapter;
  private readonly drawer: FloatingDrawer;
  private readonly storage: SelectionStorage;
  private readonly builder: MarkdownBuilder;

  private conversationId: string = PENDING_CONVERSATION_ID;
  private state: ConversationState;
  private blocks = new Map<string, BlockDescriptor>();
  private elementBlocks = new Map<HTMLElement, BlockDescriptor[]>();
  private turns: TurnDescriptor[] = [];
  private saveTimer: number | null = null;
  private switchToken = 0;
  private started = false;

  private overlay: HTMLElement | null = null;
  private hoverMark: HTMLElement | null = null;
  private marks = new Map<string, HTMLElement>();
  private controls = new Map<string, HTMLElement>();
  private turnBars = new Map<number, HTMLElement>();
  /** 拖动摘录片段的高亮容器（每个摘录一组按行拆分的矩形） */
  private rangeGroups = new Map<string, HTMLElement>();
  /** 鼠标按下位置：用于区分“点击整段”与“拖动选部分文字” */
  private dragState: { x: number; y: number; moved: boolean } | null = null;
  /** 拖动结束后浏览器仍可能派发一次 click：在此时间前忽略点击，避免误把整段取消 / 选中 */
  private suppressClickUntil = 0;
  private selectionMode = false;
  private hoverRaf: number | null = null;
  private scrollRaf: number | null = null;
  private lastScanError: string | null = null;

  constructor(options: EngineOptions) {
    this.adapter = options.adapter;
    this.drawer = options.drawer;
    this.storage = options.storage ?? new SelectionStorage();
    this.builder = new MarkdownBuilder(this.adapter);
    this.state = this.emptyState(PENDING_CONVERSATION_ID);
  }

  // ================================================================ 生命周期
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.conversationId = this.adapter.getConversationId() ?? PENDING_CONVERSATION_ID;
    await this.loadState();
    this.scan();

    window.addEventListener('pagehide', () => {
      void this.flushSave();
    });
    window.addEventListener('resize', this.handleResize);
    // 覆盖层为 position:fixed（视口坐标），页面滚动（含 ChatGPT / Gemini 的内部滚动容器）时同步重排高亮与控件
    document.addEventListener('scroll', this.handleScroll, true);
    window.addEventListener('scroll', this.handleScroll, { passive: true });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void this.flushSave();
    });
    // 选择模式下：点击段落 / 句子本体即选中；按住拖动则只选中拖过的文字（捕获阶段处理）
    document.addEventListener('click', this.handleDocumentClick, true);
    document.addEventListener('mousedown', this.handleMouseDown, true);
    document.addEventListener('mousemove', this.handleMouseMove, true);
    document.addEventListener('mouseup', this.handleMouseUp, true);
    document.addEventListener('dblclick', this.handleDoubleClick, true);
    document.addEventListener('pointermove', this.handlePointerMove, true);
    document.addEventListener('keydown', this.handleKeyDown, true);
  }

  private readonly handleResize = (): void => {
    this.layoutOverlay();
  };

  /** 任意滚动容器（window 或内部 overflow 容器）滚动时，按帧节流重排覆盖层，让高亮跟随正文 */
  private readonly handleScroll = (): void => {
    if (!this.overlay) return;
    if (this.scrollRaf !== null) return;
    this.scrollRaf = window.requestAnimationFrame(() => {
      this.scrollRaf = null;
      this.layoutOverlay();
    });
  };

  /** DOM 变更（已防抖）→ 重新扫描并增量挂载 */
  handleDomChange(): void {
    this.scan();
  }

  /** SPA 路由变化：切换会话时隔离状态，绝不串会话 */
  async handleUrlChange(_url: string, _previousUrl: string): Promise<void> {
    const nextId = this.adapter.getConversationId() ?? PENDING_CONVERSATION_ID;
    if (nextId === this.conversationId) {
      this.scan();
      return;
    }

    const token = ++this.switchToken;
    await this.flushSave();
    if (token !== this.switchToken) return;

    const previousId = this.conversationId;
    this.unmountHostUi();
    this.blocks.clear();
    this.elementBlocks.clear();
    this.turns = [];

    if (previousId === PENDING_CONVERSATION_ID && nextId !== PENDING_CONVERSATION_ID) {
      await this.storage.migrate(this.adapter.platform, previousId, nextId);
      if (token !== this.switchToken) return;
    }

    this.conversationId = nextId;
    await this.loadState();
    if (token !== this.switchToken) return;

    this.scan();
  }

  // ================================================================ 选择模式
  /**
   * 浮窗交互拆成四个语义明确的动作，不再用一个按钮混做“开启 / 关闭 / 完成”：
   * - startSelecting：开始选择（关闭抽屉，进入选择模式）；
   * - finishSelecting：完成选择（退出选择模式并打开抽屉查看 / 导出）；
   * - cancelSelecting：取消选择（仅退出选择模式，已选内容保留，不打开抽屉；Esc 同效）。
   */
  startSelecting(): void {
    if (this.selectionMode) return;
    this.setSelectionMode(true);
    this.drawer.close();
  }

  finishSelecting(): void {
    if (this.selectionMode) this.setSelectionMode(false);
    this.drawer.open();
  }

  cancelSelecting(): void {
    if (this.selectionMode) this.setSelectionMode(false);
  }

  /** 抽屉头部按钮：未选择时开始选择；选择中点击视为“完成选择” */
  toggleSelecting(): void {
    if (this.selectionMode) this.finishSelecting();
    else this.startSelecting();
  }

  setSelectionMode(enabled: boolean): void {
    if (this.selectionMode === enabled) return;
    this.selectionMode = enabled;
    if (enabled) document.documentElement.setAttribute('data-td-selecting', 'true');
    else {
      document.documentElement.removeAttribute('data-td-selecting');
      this.dragState = null;
      window.getSelection()?.removeAllRanges();
      this.hideHoverMark();
    }
    this.layoutOverlay();
    this.pushDrawerState('full');
  }

  isSelecting(): boolean {
    return this.selectionMode;
  }

  // ================================================================ 状态加载 / 保存
  private emptyState(conversationId: string): ConversationState {
    return {
      platform: this.adapter.platform,
      conversation_id: conversationId,
      title: '',
      url: location.href,
      items: [],
      updated_at: Date.now(),
    };
  }

  private async loadState(): Promise<void> {
    const loaded = await this.storage.load(this.adapter.platform, this.conversationId);
    const title = this.adapter.getConversationTitle();
    if (loaded) {
      this.state = loaded;
      this.state.conversation_id = this.conversationId;
      if (title) this.state.title = title;
    } else {
      this.state = this.emptyState(this.conversationId);
      this.state.title = title;
    }
  }

  private scheduleSave(): void {
    this.state.updated_at = Date.now();
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, SAVE_DEBOUNCE_MS);
  }

  private async flushSave(): Promise<void> {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await this.saveNow();
  }

  private async saveNow(): Promise<void> {
    await this.storage.save({
      ...this.state,
      platform: this.adapter.platform,
      conversation_id: this.conversationId,
    });
  }

  // ================================================================ 扫描与覆盖层
  scan(): void {
    if (!this.started) return;
    try {
      this.scanInternal();
      this.lastScanError = null;
    } catch (error) {
      // 单个页面结构异常不应让整个插件失效：记录错误并仍然把状态同步给抽屉
      this.lastScanError = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.warn('[采思] 扫描页面内容失败：', error);
    }
    if (this.blocks.size === 0) this.logEmptyScan();
    this.persistScanDiagnostics();
    this.pushDrawerState('full');
  }

  private diagSignature = '';

  /**
   * 把最近一次扫描的摘要（布局类型 / 命中计数 / 轮次与块数量，不含正文）写入 chrome.storage.local：
   * 真实环境里识别不到内容时，无需打开控制台也能从存储中看到页面结构识别情况。
   */
  private persistScanDiagnostics(): void {
    try {
      const signature = `${location.href}|${this.turns.length}|${this.blocks.size}|${this.lastScanError ?? ''}`;
      if (signature === this.diagSignature) return;
      this.diagSignature = signature;
      void this.storage.saveDiagnostics({
        ts: Date.now(),
        ...this.collectDiagnostics(),
      });
    } catch {
      // 诊断失败不影响主流程
    }
  }

  private scanInternal(): void {
    const turns = this.adapter.getTurns();
    this.turns = turns;

    const blocks = new Map<string, BlockDescriptor>();
    const elementBlocks = new Map<HTMLElement, BlockDescriptor[]>();
    for (const turn of turns) {
      for (const block of this.adapter.collectBlocks(turn)) {
        blocks.set(block.id, block);
        const list = elementBlocks.get(block.element);
        if (list) list.push(block);
        else elementBlocks.set(block.element, [block]);
      }
    }
    this.blocks = blocks;
    this.elementBlocks = elementBlocks;

    // 同步标题（新对话在首轮回复后才会生成标题）
    const title = this.adapter.getConversationTitle();
    if (title && title !== this.state.title) {
      this.state.title = title;
      this.scheduleSave();
    }

    this.cleanupStaleUi(turns, blocks);
    this.refreshSelectedContent();
    this.renderOverlay();
    this.syncAllUi();
    this.layoutOverlay();
  }

  // ================================================================ 诊断（页面结构识别失败时排查）
  private emptyScanKey = '';

  private collectDiagnostics(): Record<string, unknown> {
    return {
      ...this.adapter.collectDiagnostics(),
      engineTurns: this.turns.length,
      engineBlocks: this.blocks.size,
      selectionMode: this.selectionMode,
      scanError: this.lastScanError,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
    };
  }

  /** 未识别到任何内容块时，仅在 URL / 错误变化时打印一次诊断，避免流式输出期间刷屏 */
  private logEmptyScan(): void {
    const key = `${location.href}|${this.lastScanError ?? ''}`;
    if (key === this.emptyScanKey) return;
    this.emptyScanKey = key;
    console.info('[采思] 未识别到可选取的对话内容，诊断信息：', this.collectDiagnostics());
  }

  /** 复制诊断信息（抽屉空状态里的“复制诊断信息”按钮） */
  async copyDiagnostics(): Promise<void> {
    const text = JSON.stringify(this.collectDiagnostics(), null, 2);
    console.info('[采思] 诊断信息：\n' + text);
    const ok = await copyToClipboard(text);
    this.drawer.toast(ok ? '诊断信息已复制，可发给开发者排查' : '复制失败，请查看页面控制台');
  }

  private ensureOverlay(): HTMLElement {
    if (this.overlay && this.overlay.isConnected) return this.overlay;
    const overlay = document.createElement('div');
    overlay.className = 'td-overlay';
    overlay.dataset.tdUi = 'true';
    // 挂在 <html> 下：position:fixed 不依赖 body 是否被 transform / contain 影响
    document.documentElement.appendChild(overlay);
    this.overlay = overlay;
    return overlay;
  }

  /** 覆盖层内容每次扫描整表重建：与宿主 DOM 解耦，表格 / 代码块等任意元素都能正常挂控件 */
  private renderOverlay(): void {
    const overlay = this.ensureOverlay();
    // 先在离线片段里构建完整覆盖层再一次性替换：即使中途出错也不会留下半截 UI
    const frag = document.createDocumentFragment();
    this.marks.clear();
    this.controls.clear();
    this.turnBars.clear();
    this.rangeGroups.clear();

    const hover = document.createElement('div');
    hover.className = 'td-hover-mark';
    hover.dataset.tdUi = 'true';
    frag.appendChild(hover);
    this.hoverMark = hover;

    for (const turn of this.turns) {
      const bar = document.createElement('div');
      bar.className = 'td-turn-actions';
      bar.dataset.tdUi = 'true';
      bar.dataset.tdTurn = String(turn.turnIndex);

      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'td-turn-btn';
      button.dataset.tdUi = 'true';
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.onTurnActionClick(turn.turnIndex);
      });

      const count = document.createElement('span');
      count.className = 'td-turn-count';
      count.dataset.tdUi = 'true';

      bar.append(button, count);
      frag.appendChild(bar);
      this.turnBars.set(turn.turnIndex, bar);
    }

    for (const block of this.blocks.values()) {
      const mark = document.createElement('div');
      mark.className = 'td-mark';
      mark.dataset.tdUi = 'true';
      mark.dataset.tdFor = block.id;
      frag.appendChild(mark);
      this.marks.set(block.id, mark);

      const controls = this.buildControls(block.id, false);
      frag.appendChild(controls);
      this.controls.set(block.id, controls);
    }
    overlay.replaceChildren(frag);
    // 拖动摘录片段的高亮与控件（按已保存的字符区间重建）
    this.syncRangeOverlay();
  }

  /** 构造一块内容的高亮控制条（勾选框 + 铅笔），整段与拖动摘录共用 */
  private buildControls(id: string, checked: boolean): HTMLElement {
    const controls = document.createElement('span');
    controls.className = 'td-controls';
    controls.dataset.tdUi = 'true';
    controls.dataset.tdFor = id;

    const check = document.createElement('button');
    check.type = 'button';
    check.className = checked ? 'td-check td-checked' : 'td-check';
    check.dataset.tdUi = 'true';
    check.setAttribute('role', 'checkbox');
    check.setAttribute('aria-checked', checked ? 'true' : 'false');
    check.setAttribute('aria-label', '选择此段');
    check.title = checked ? '取消选择此段' : '选择此段（纳入导出）';
    check.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleTarget(id);
    });

    const annotate = document.createElement('button');
    annotate.type = 'button';
    annotate.className = checked ? 'td-annotate' : 'td-annotate td-hidden';
    annotate.dataset.tdUi = 'true';
    annotate.appendChild(createPencilIcon());
    annotate.title = '添加批注';
    annotate.setAttribute('aria-label', '添加或编辑批注');
    annotate.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.openAnnotationBox(id);
    });

    controls.append(check, annotate);
    return controls;
  }

  /** 切换任意目标（整段块或拖动摘录片段）的选中状态 */
  private toggleTarget(id: string): void {
    if (this.blocks.has(id)) this.toggleBlock(id);
    else this.removeItems([id]);
  }

  /**
   * 同步拖动摘录片段的覆盖层 DOM：
   * 每条摘录对应一个 .td-range-group（内部按行放高亮矩形）与一条控制条；
   * 片段被移除 / 来源块不在页面上时同步清理。
   */
  private syncRangeOverlay(): void {
    const overlay = this.overlay;
    if (!overlay) return;
    const wanted = new Set<string>();
    for (const item of this.state.items) {
      if (!isRangeItem(item)) continue;
      const block = this.blocks.get(item.source_block_id);
      if (!block || !block.element.isConnected) continue;
      wanted.add(item.id);
      if (this.rangeGroups.has(item.id)) continue;
      const group = document.createElement('div');
      group.className = 'td-range-group';
      group.dataset.tdUi = 'true';
      group.dataset.tdFor = item.id;
      overlay.appendChild(group);
      this.rangeGroups.set(item.id, group);
      const controls = this.buildControls(item.id, true);
      overlay.appendChild(controls);
      this.controls.set(item.id, controls);
    }
    for (const [id, group] of Array.from(this.rangeGroups)) {
      if (wanted.has(id)) continue;
      group.remove();
      this.rangeGroups.delete(id);
      this.controls.get(id)?.remove();
      this.controls.delete(id);
    }
  }

  private syncAllUi(): void {
    // 宿主元素标记（类名仍保留 td-block / td-selected 便于状态查询；单块元素额外写入 data 属性便于定位）
    for (const [el, blocks] of this.elementBlocks) {
      const first = blocks[0];
      el.classList.add('td-block');
      el.classList.toggle('td-line-host', blocks.some((block) => block.lineIndex !== undefined));
      el.classList.toggle('td-selected', blocks.some((block) => this.isSelected(block.id)));
      el.dataset.tdRole = first.role;
      el.dataset.tdType = first.type;
      if (blocks.length === 1) el.dataset.tdBlockId = first.id;
      else delete el.dataset.tdBlockId;
    }

    for (const turn of this.turns) {
      turn.contentRoot.classList.add('td-root');
      turn.contentRoot.dataset.tdRole = turn.role;
    }

    for (const block of this.blocks.values()) {
      const item = this.getItem(block.id);
      const mark = this.marks.get(block.id);
      if (mark) mark.classList.toggle('td-selected', Boolean(item));

      const controls = this.controls.get(block.id);
      if (!controls) continue;
      const check = controls.querySelector<HTMLElement>('.td-check');
      const annotate = controls.querySelector<HTMLElement>('.td-annotate');
      if (check) {
        check.setAttribute('aria-checked', item ? 'true' : 'false');
        check.classList.toggle('td-checked', Boolean(item));
        check.title = item ? '取消选择此段' : '选择此段（纳入导出）';
      }
      if (annotate) {
        const hasAnnotation = Boolean(item && item.annotation.trim());
        annotate.classList.toggle('td-hidden', !item && !hasAnnotation);
        annotate.classList.toggle('td-has-annotation', hasAnnotation);
        annotate.title = hasAnnotation ? '编辑批注（已有批注）' : '添加批注';
      }
    }

    // 拖动摘录片段的控制条：始终勾选，铅笔常显，有批注时高亮
    for (const item of this.state.items) {
      if (!isRangeItem(item)) continue;
      const controls = this.controls.get(item.id);
      if (!controls) continue;
      const check = controls.querySelector<HTMLElement>('.td-check');
      if (check) {
        check.setAttribute('aria-checked', 'true');
        check.classList.add('td-checked');
        check.title = '取消选择此摘录';
      }
      const annotate = controls.querySelector<HTMLElement>('.td-annotate');
      if (annotate) {
        const hasAnnotation = Boolean(item.annotation.trim());
        annotate.classList.remove('td-hidden');
        annotate.classList.toggle('td-has-annotation', hasAnnotation);
        annotate.title = hasAnnotation ? '编辑批注（已有批注）' : '添加批注';
      }
    }

    for (const turn of this.turns) this.syncTurnAction(turn);
  }

  private syncTurnAction(turn: TurnDescriptor): void {
    const bar = this.turnBars.get(turn.turnIndex);
    if (!bar) return;
    const blocks = this.turnBlocks(turn.turnIndex);
    const selected = blocks.filter((block) => this.isSelected(block.id)).length;
    const allSelected = blocks.length > 0 && selected === blocks.length;

    const button = bar.querySelector<HTMLElement>('.td-turn-btn');
    const count = bar.querySelector<HTMLElement>('.td-turn-count');
    if (button) {
      button.textContent = allSelected ? '取消本条' : '全选本条';
      button.classList.toggle('td-all-selected', allSelected);
    }
    if (count) count.textContent = selected > 0 ? `${selected}/${blocks.length}` : '';
  }

  // ================================================================ 覆盖层定位
  /**
   * 覆盖层是 position:fixed 的视口坐标层：
   * - 坐标一律使用 getBoundingClientRect 的视口值，不再叠加 window.scrollX/Y
   *   （ChatGPT / Gemini 的滚动发生在内部 overflow 容器里，window.scrollY 恒为 0，叠加滚动量反而错位）；
   * - 滚动时由 handleScroll 按帧重排，高亮框始终贴着正文；
   * - 与滚动容器（overflow: hidden/auto/scroll）相交裁剪，滚出可视区的内容不会把高亮画到侧栏 / 顶栏上。
   */
  private toLayoutRect(rect: { left: number; top: number; width: number; height: number }): LayoutRect {
    return {
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
    };
  }

  /**
   * 元素在视口中真正可见的裁剪矩形（视口 ∩ 所有会裁剪的祖先滚动容器）。
   * 按祖先链记忆化：同一轮布局里共享祖先的块只计算一次，滚动时不会因 getComputedStyle 过多而卡顿。
   */
  private clipRectFor(el: HTMLElement, cache: Map<HTMLElement, LayoutRect>, viewport: LayoutRect): LayoutRect {
    const cached = cache.get(el);
    if (cached) return cached;
    const parent = el.parentElement;
    const base =
      parent && parent !== document.body && parent !== document.documentElement
        ? this.clipRectFor(parent, cache, viewport)
        : viewport;
    const rect: LayoutRect = { ...base };
    const style = window.getComputedStyle(el);
    const overflowX = style.overflowX || style.overflow || 'visible';
    const overflowY = style.overflowY || style.overflow || 'visible';
    if (overflowX !== 'visible' || overflowY !== 'visible') {
      const box = el.getBoundingClientRect();
      if (box.width > 0 || box.height > 0) {
        if (overflowX !== 'visible') {
          rect.left = Math.max(rect.left, box.left);
          rect.right = Math.min(rect.right, box.right);
        }
        if (overflowY !== 'visible') {
          rect.top = Math.max(rect.top, box.top);
          rect.bottom = Math.min(rect.bottom, box.bottom);
        }
      }
    }
    rect.width = Math.max(0, rect.right - rect.left);
    rect.height = Math.max(0, rect.bottom - rect.top);
    cache.set(el, rect);
    return rect;
  }

  private intersectRect(a: LayoutRect, b: LayoutRect): LayoutRect | null {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const right = Math.min(a.right, b.right);
    const bottom = Math.min(a.bottom, b.bottom);
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return null;
    return { left, top, right, bottom, width, height };
  }

  private blockBounds(
    block: BlockDescriptor,
    clipCache?: Map<HTMLElement, LayoutRect>,
    viewport?: LayoutRect,
  ): LayoutRect | null {
    const el = block.element;
    if (!el.isConnected) return null;
    let raw: LayoutRect;
    if (block.lineIndex !== undefined) {
      const rects = lineClientRects(el, block.lineIndex).filter((rect) => rect.width > 0 || rect.height > 0);
      if (rects.length === 0) return null;
      const left = Math.min(...rects.map((rect) => rect.left));
      const top = Math.min(...rects.map((rect) => rect.top));
      const right = Math.max(...rects.map((rect) => rect.right));
      const bottom = Math.max(...rects.map((rect) => rect.bottom));
      raw = this.toLayoutRect({ left, top, width: right - left, height: bottom - top });
    } else {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return null;
      raw = this.toLayoutRect(rect);
    }
    if (!clipCache || !viewport) return raw;
    return this.intersectRect(raw, this.clipRectFor(el, clipCache, viewport));
  }

  private viewportRect(): LayoutRect {
    const width = document.documentElement.clientWidth || window.innerWidth || 0;
    const height = document.documentElement.clientHeight || window.innerHeight || 0;
    return { left: 0, top: 0, right: width, bottom: height, width, height };
  }

  /** 块在视口内是否还有足够可见区域（滚出视野 / 只剩 1px 边缘时不再绘制高亮与控件） */
  private isVisibleBounds(bounds: LayoutRect | null): bounds is LayoutRect {
    return Boolean(bounds && bounds.width >= 6 && bounds.height >= 6);
  }

  /**
   * 统一计算高亮框、勾选控件与“全选本条”的视口坐标：
   * - 勾选控件排成一行（宽 50 左右、高 22），相邻句子 / 段落之间不会再上下重叠；
   * - 右侧留白不足时自动收进内容内侧，并通过占位碰撞检测依次下移，避免与“全选本条”或相邻控件重叠；
   * - 批注框位于正文流内（块下方），控件始终在块顶部 / 行中线，二者不会重叠。
   */
  private layoutOverlay(): void {
    if (!this.overlay) return;
    // 布局变化（滚动 / 缩放 / 选择变化 / 批注框开合）后旧悬停框坐标失效，先隐藏，等下一次指针移动再重算
    this.hideHoverMark();
    const viewportRight = document.documentElement.clientWidth || window.innerWidth || 0;
    const viewportBottom = document.documentElement.clientHeight || window.innerHeight || 0;
    const viewport: LayoutRect = { left: 0, top: 0, right: viewportRight, bottom: viewportBottom, width: viewportRight, height: viewportBottom };
    const placed: LayoutRect[] = [];
    const clipCache = new Map<HTMLElement, LayoutRect>();
    const boundsCache = new Map<string, LayoutRect | null>();
    const boundsOf = (block: BlockDescriptor): LayoutRect | null => {
      if (boundsCache.has(block.id)) return boundsCache.get(block.id) ?? null;
      const value = this.blockBounds(block, clipCache, viewport);
      boundsCache.set(block.id, value);
      return value;
    };

    // 1) 高亮框
    for (const block of this.blocks.values()) {
      const mark = this.marks.get(block.id);
      if (!mark) continue;
      const bounds = boundsOf(block);
      if (!this.isVisibleBounds(bounds)) {
        this.setOverlayHidden(mark, true);
        continue;
      }
      this.setOverlayHidden(mark, false);
      const extendLeft = block.type === 'list_item' ? 20 : 2;
      const left = bounds.left - extendLeft;
      const top = bounds.top - 1;
      // 右侧不向外扩展，避免在窄视口下把文档撑出 2px 横向滚动条
      const width = bounds.width + extendLeft;
      const height = bounds.height + 2;
      mark.style.left = `${left}px`;
      mark.style.top = `${top}px`;
      mark.style.width = `${Math.max(width, 0)}px`;
      mark.style.height = `${Math.max(height, 0)}px`;
    }

    // 2) “全选本条”：优先放在勾选控件列外侧（留白充足时与控件完全不冲突）
    for (const turn of this.turns) {
      const bar = this.turnBars.get(turn.turnIndex);
      if (!bar) continue;
      const rootRect = turn.contentRoot.getBoundingClientRect();
      if (rootRect.width === 0 && rootRect.height === 0) {
        this.setOverlayHidden(bar, true);
        continue;
      }
      const raw = this.toLayoutRect(rootRect);
      const bounds = this.intersectRect(raw, this.clipRectFor(turn.contentRoot, clipCache, viewport));
      if (!this.isVisibleBounds(bounds)) {
        this.setOverlayHidden(bar, true);
        continue;
      }
      this.setOverlayHidden(bar, false);
      const barW = bar.offsetWidth || TURN_BAR_WIDTH_FALLBACK;
      const barH = bar.offsetHeight || TURN_BAR_HEIGHT_FALLBACK;
      const isUser = turn.role === 'user';
      let left = isUser
        ? bounds.left - 18 - CONTROL_ROW_WIDTH - 6 - barW
        : bounds.right + 8 + CONTROL_ROW_WIDTH + 6;
      let top = bounds.top;
      if (left < 4 || left + barW > viewportRight - 4) {
        left = isUser ? bounds.left + 6 : bounds.right - barW - 6;
        top = bounds.top + 4;
      }
      top = Math.max(2, Math.min(top, Math.max(2, viewportBottom - barH - 2)));
      this.applyBox(bar, left, top, barW, barH);
      placed.push({ left, top, right: left + barW, bottom: top + barH, width: barW, height: barH });
    }

    // 3) 勾选控件
    for (const block of this.blocks.values()) {
      const controls = this.controls.get(block.id);
      if (!controls) continue;
      const bounds = boundsOf(block);
      if (!this.isVisibleBounds(bounds)) {
        this.setOverlayHidden(controls, true);
        continue;
      }
      this.setOverlayHidden(controls, false);
      const w = controls.offsetWidth || CONTROL_ROW_WIDTH;
      const h = controls.offsetHeight || CONTROL_ROW_HEIGHT;
      const isUser = block.role === 'user';
      const isLine = block.lineIndex !== undefined;

      let top = isLine ? bounds.top + Math.max(0, (bounds.height - h) / 2) : bounds.top + 1;
      const preferLeft = isUser ? bounds.left - 18 - w : bounds.right + 8;
      const insideLeft = isUser ? bounds.left + 6 : bounds.right - w - 6;
      const fits = isUser ? preferLeft >= 4 : preferLeft + w <= viewportRight - 4;
      const left = fits ? preferLeft : insideLeft;

      // 与已放置的矩形（全选条 / 其他控件）做占位避让
      let guard = 0;
      while (guard < 80) {
        const candidate: LayoutRect = { left, top, right: left + w, bottom: top + h, width: w, height: h };
        const hit = placed.find(
          (rect) =>
            candidate.left < rect.right + 2 &&
            candidate.right + 2 > rect.left &&
            candidate.top < rect.bottom + 2 &&
            candidate.bottom + 2 > rect.top,
        );
        if (!hit) break;
        top = hit.bottom + 2;
        guard += 1;
      }
      top = Math.max(2, top);
      this.applyBox(controls, left, top, w, h);
      placed.push({ left, top, right: left + w, bottom: top + h, width: w, height: h });
    }

    // 4) 拖动摘录片段：按字符区间重算 Range 的每行矩形，裁剪到可视区并定位控件
    for (const item of this.state.items) {
      if (!isRangeItem(item)) continue;
      const group = this.rangeGroups.get(item.id);
      const controls = this.controls.get(item.id);
      if (!group) continue;
      const block = this.blocks.get(item.source_block_id);
      if (!block || !block.element.isConnected) {
        this.setOverlayHidden(group, true);
        if (controls) this.setOverlayHidden(controls, true);
        continue;
      }
      const range = rangeForOffsets(block.element, item.range_start, item.range_end);
      const clip = this.clipRectFor(block.element, clipCache, viewport);
      const rects = range && typeof range.getClientRects === 'function' ? Array.from(range.getClientRects()) : [];
      const pieces: HTMLElement[] = [];
      let bounds: LayoutRect | null = null;
      for (const rect of rects) {
        if (rect.width <= 0 && rect.height <= 0) continue;
        const visible = this.intersectRect(this.toLayoutRect(rect), clip);
        if (!visible || visible.width < 0.5 || visible.height < 0.5) continue;
        const piece = document.createElement('div');
        piece.className = 'td-range-rect';
        piece.dataset.tdUi = 'true';
        piece.style.left = `${visible.left}px`;
        piece.style.top = `${visible.top}px`;
        piece.style.width = `${visible.width}px`;
        piece.style.height = `${visible.height}px`;
        pieces.push(piece);
        bounds = bounds ? unionRects(bounds, visible) : visible;
      }
      group.replaceChildren(...pieces);
      if (pieces.length === 0 || !bounds) {
        this.setOverlayHidden(group, true);
        if (controls) this.setOverlayHidden(controls, true);
        continue;
      }
      this.setOverlayHidden(group, false);
      if (!controls) continue;
      const w = controls.offsetWidth || CONTROL_ROW_WIDTH;
      const h = controls.offsetHeight || CONTROL_ROW_HEIGHT;
      const isUser = item.role === 'user';
      const preferLeft = isUser ? bounds.left - 18 - w : bounds.right + 8;
      const insideLeft = isUser ? bounds.left + 6 : bounds.right - w - 6;
      const fits = isUser ? preferLeft >= 4 : preferLeft + w <= viewportRight - 4;
      const left = fits ? preferLeft : insideLeft;
      let top = bounds.top + Math.max(0, (bounds.height - h) / 2);
      let guard = 0;
      while (guard < 80) {
        const candidate: LayoutRect = { left, top, right: left + w, bottom: top + h, width: w, height: h };
        const hit = placed.find(
          (rect) =>
            candidate.left < rect.right + 2 &&
            candidate.right + 2 > rect.left &&
            candidate.top < rect.bottom + 2 &&
            candidate.bottom + 2 > rect.top,
        );
        if (!hit) break;
        top = hit.bottom + 2;
        guard += 1;
      }
      top = Math.max(2, top);
      this.setOverlayHidden(controls, false);
      this.applyBox(controls, left, top, w, h);
      placed.push({ left, top, right: left + w, bottom: top + h, width: w, height: h });
    }
  }

  /** 覆盖层子元素显隐：用内联 !important 压过选择模式下 CSS 的 display:flex !important */
  private setOverlayHidden(el: HTMLElement, hidden: boolean): void {
    if (hidden) el.style.setProperty('display', 'none', 'important');
    else el.style.removeProperty('display');
  }

  private applyBox(el: HTMLElement, left: number, top: number, width: number, height: number): void {
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
  }

  // ================================================================ 选择模式交互
  /** 事件坐标命中的内容块（行块按行矩形精确命中；普通块命中最内层 td-block） */
  private blockAtPoint(target: EventTarget | null, x: number, y: number): BlockDescriptor | null {
    if (!target || !(target instanceof Element)) return null;
    if (target.closest('[data-td-ui="true"], .td-annotation-box')) return null;
    const host = target.closest('.td-block') as HTMLElement | null;
    if (!host) return null;
    const blocks = this.elementBlocks.get(host);
    if (!blocks || blocks.length === 0) return null;
    if (blocks.length === 1 && blocks[0].lineIndex === undefined) return blocks[0];
    const lineIndex = lineIndexAtPoint(host, x, y);
    const match = blocks.find((block) => block.lineIndex === lineIndex);
    if (match) return match;
    // 非行块（例如带排除子节点的列表项自身）
    return blocks.find((block) => block.lineIndex === undefined) ?? null;
  }

  private readonly handleDocumentClick = (event: MouseEvent): void => {
    if (!this.selectionMode) return;
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    // 插件自己的控件（复选框 / 完成 / 取消 / 抽屉等）始终放行，不受拖动后的点击抑制影响
    if (target?.closest?.('[data-td-ui="true"], .td-annotation-box')) return;
    // 刚结束一次拖动选取：忽略浏览器补发的 click，避免误切整段
    if (Date.now() < this.suppressClickUntil) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      return;
    }
    const block = this.blockAtPoint(target, event.clientX, event.clientY);
    if (!block) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    this.toggleBlock(block.id);
  };

  // ---------------------------------------------------------------- 拖动选取部分文字
  private readonly handleMouseDown = (event: MouseEvent): void => {
    if (!this.selectionMode || event.button !== 0) return;
    const target = event.target as Element | null;
    if (target?.closest?.('[data-td-ui="true"], .td-annotation-box')) return;
    this.dragState = { x: event.clientX, y: event.clientY, moved: false };
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (!this.dragState) return;
    if (Math.abs(event.clientX - this.dragState.x) > 4 || Math.abs(event.clientY - this.dragState.y) > 4) {
      this.dragState.moved = true;
      this.hideHoverMark();
    }
  };

  private readonly handleMouseUp = (event: MouseEvent): void => {
    const drag = this.dragState;
    this.dragState = null;
    if (!this.selectionMode || !drag || !drag.moved) return;
    // 拖动结束后浏览器仍可能派发一次 click：短时间内忽略，避免整段被再次切换
    this.suppressClickUntil = Date.now() + 400;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const spans = this.collectRangeSpans(selection.getRangeAt(0));
    selection.removeAllRanges();
    this.hideHoverMark();
    if (spans.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.addRangeSpans(spans);
  };

  /** 双击选词同样按“拖动选取的部分”处理，而不是切换整段 */
  private readonly handleDoubleClick = (event: MouseEvent): void => {
    if (!this.selectionMode) return;
    const target = event.target as Element | null;
    if (target?.closest?.('[data-td-ui="true"], .td-annotation-box')) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const spans = this.collectRangeSpans(selection.getRangeAt(0));
    if (spans.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    selection.removeAllRanges();
    this.suppressClickUntil = Date.now() + 250;
    this.hideHoverMark();
    this.addRangeSpans(spans);
  };

  /** 把当前文字选区拆成各内容块内的字符区间（跨块拖动会按块 / 按行分别生成摘录） */
  private collectRangeSpans(range: Range): TextSpan[] {
    const hosts = new Set<HTMLElement>();
    for (const el of this.elementBlocks.keys()) {
      if (!el.isConnected) continue;
      try {
        if (range.intersectsNode(el)) hosts.add(el);
      } catch {
        // 忽略跨文档等异常节点
      }
    }
    if (hosts.size === 0) return [];
    // 只保留最内层宿主：避免父列表项把子列表项的文字重复摘一遍
    const innermost = Array.from(hosts).filter((el) => !Array.from(hosts).some((other) => other !== el && el.contains(other)));
    const spans: TextSpan[] = [];
    for (const host of innermost) {
      const blocks = this.elementBlocks.get(host) ?? [];
      if (blocks.length === 0) continue;
      const full = host.textContent ?? '';
      const total = full.length;
      if (total === 0) continue;
      let start = 0;
      let end = total;
      if (host.contains(range.startContainer)) start = textOffsetIn(host, range.startContainer, range.startOffset);
      if (host.contains(range.endContainer)) end = textOffsetIn(host, range.endContainer, range.endOffset);
      if (end <= start) continue;

      if (blocks.length === 1) {
        const span = trimSpan(full, blocks[0], start, end);
        if (span) spans.push(span);
        continue;
      }
      if (blocks.every((block) => block.lineIndex !== undefined)) {
        const lineRanges = lineTextRanges(host);
        for (const block of blocks) {
          const line = lineRanges[block.lineIndex ?? 0];
          if (!line) continue;
          const s = Math.max(start, line.start);
          const e = Math.min(end, line.end);
          if (e <= s) continue;
          const span = trimSpan(full, block, s, e);
          if (span) spans.push(span);
        }
        continue;
      }
      const block = blocks.find((b) => b.lineIndex === undefined) ?? blocks[0];
      const span = trimSpan(full, block, start, end);
      if (span) spans.push(span);
    }
    return spans;
  }

  /** 把拖动选中的文字区间写入已选片段：整段已选则替换为部分摘录；同块重叠的旧摘录被新摘录替换 */
  private addRangeSpans(spans: TextSpan[]): void {
    if (spans.length === 0) return;
    const removeIds = new Set<string>();
    const additions: SelectedItem[] = [];
    for (const span of spans) {
      const block = span.block;
      const text = span.text.trim();
      if (!text) continue;
      const id = `${block.id}::r${span.start}-${span.end}`;
      // 整段已选时拖动其中一部分：无论该摘录是否已存在，都要把整段替换掉
      if (this.isSelected(block.id)) removeIds.add(block.id);
      if (this.state.items.some((item) => item.id === id)) continue;
      for (const item of this.state.items) {
        if (!isRangeItem(item) || item.source_block_id !== block.id) continue;
        if (span.start < item.range_end && span.end > item.range_start) removeIds.add(item.id);
      }
      additions.push({
        id,
        turn_index: block.turnIndex,
        role: block.role,
        type: block.type,
        content_md: text,
        annotation: '',
        selected_at: Date.now(),
        source_block_id: block.id,
        range_start: span.start,
        range_end: span.end,
      });
    }
    if (removeIds.size === 0 && additions.length === 0) return;
    if (removeIds.size > 0) {
      this.state.items = this.state.items.filter((item) => !removeIds.has(item.id));
      removeIds.forEach((id) => this.findAnnotationBox(id)?.remove());
    }
    this.state.items.push(...additions);
    this.afterSelectionChange();
  }

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.selectionMode) return;
    if (this.dragState) return;
    const target = event.target;
    const x = event.clientX;
    const y = event.clientY;
    if (this.hoverRaf !== null) return;
    this.hoverRaf = window.requestAnimationFrame(() => {
      this.hoverRaf = null;
      this.updateHoverMark(target, x, y);
    });
  };

  private updateHoverMark(target: EventTarget | null, x: number, y: number): void {
    if (!this.selectionMode || !this.hoverMark) {
      this.hideHoverMark();
      return;
    }
    const block = this.blockAtPoint(target, x, y);
    const viewport = this.viewportRect();
    const bounds = block ? this.blockBounds(block, new Map(), viewport) : null;
    if (!block || !this.isVisibleBounds(bounds)) {
      this.hideHoverMark();
      return;
    }
    const extendLeft = block.type === 'list_item' ? 20 : 2;
    this.hoverMark.style.left = `${bounds.left - extendLeft}px`;
    this.hoverMark.style.top = `${bounds.top - 1}px`;
    this.hoverMark.style.width = `${Math.max(bounds.width + extendLeft, 0)}px`;
    this.hoverMark.style.height = `${Math.max(bounds.height + 2, 0)}px`;
    this.hoverMark.classList.add('is-on');
  }

  private hideHoverMark(): void {
    this.hoverMark?.classList.remove('is-on');
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && this.selectionMode) {
      // Esc 只取消选择（退出选择模式、保留已选内容），不会打开抽屉
      this.cancelSelecting();
    }
  };

  // ================================================================ 清理
  /** 清理已经不属于任何内容块 / 轮次的残留 UI 与孤立批注框 */
  private cleanupStaleUi(turns: TurnDescriptor[], blocks: Map<string, BlockDescriptor>): void {
    const blockElements = new Set<HTMLElement>();
    blocks.forEach((block) => blockElements.add(block.element));

    const rangeIds = new Set(
      this.state.items.filter((item) => isRangeItem(item) && blocks.has(item.source_block_id)).map((item) => item.id),
    );
    document.querySelectorAll<HTMLElement>('.td-annotation-box').forEach((box) => {
      const id = box.dataset.tdFor;
      if (!id) {
        box.remove();
        return;
      }
      if (rangeIds.has(id)) return;
      const block = blocks.get(id);
      if (!block || !block.element.isConnected) box.remove();
    });

    document.querySelectorAll<HTMLElement>('.td-block').forEach((el) => {
      if (blockElements.has(el)) return;
      el.classList.remove('td-block', 'td-selected', 'td-line-host');
      delete el.dataset.tdBlockId;
      delete el.dataset.tdType;
      delete el.dataset.tdRole;
    });

    const roots = new Set<HTMLElement>();
    turns.forEach((turn) => roots.add(turn.contentRoot));
    document.querySelectorAll<HTMLElement>('.td-root').forEach((root) => {
      if (roots.has(root)) return;
      root.classList.remove('td-root');
      delete root.dataset.tdRole;
    });

    // 旧版本残留在宿主元素内部的控件 / 全选条（升级热替换时清理；覆盖层内的不动）
    document.querySelectorAll<HTMLElement>('.td-controls, .td-turn-actions').forEach((node) => {
      if (node.closest('.td-overlay')) return;
      node.remove();
    });
  }

  /** 流式输出期间，已勾选片段的快照内容随页面更新（避免导出半截内容） */
  private refreshSelectedContent(): void {
    let changed = false;
    for (const item of this.state.items) {
      const block = this.blocks.get(item.id);
      if (!block) continue;
      try {
        const fresh = this.builder.convertBlock(block);
        if (fresh && fresh !== item.content_md) {
          item.content_md = fresh;
          changed = true;
        }
      } catch {
        // 保留旧快照，导出时再重试
      }
    }
    if (changed) this.scheduleSave();
  }

  // ================================================================ 勾选操作
  private turnBlocks(turnIndex: number): BlockDescriptor[] {
    const result: BlockDescriptor[] = [];
    for (const block of this.blocks.values()) {
      if (block.turnIndex === turnIndex) result.push(block);
    }
    return result.sort((a, b) => a.blockIndex - b.blockIndex);
  }

  private getItem(id: string): SelectedItem | undefined {
    return this.state.items.find((item) => item.id === id);
  }

  private isSelected(id: string): boolean {
    return this.getItem(id) !== undefined;
  }

  /** 切换单个内容块的勾选状态（页面复选框 / 段落本体点击 / 抽屉移除共用） */
  toggleBlock(id: string): void {
    if (this.isSelected(id)) this.removeItems([id]);
    else this.addBlocks([id]);
  }

  addBlocks(ids: string[]): void {
    let changed = false;
    for (const id of ids) {
      if (this.isSelected(id)) continue;
      const block = this.blocks.get(id);
      if (!block) continue;
      let contentMd = '';
      try {
        contentMd = this.builder.convertBlock(block);
      } catch (error) {
        console.warn('[采思] 内容块转换失败，使用纯文本兜底：', error);
        contentMd = (block.element.textContent ?? '').trim();
      }
      if (!contentMd) continue;
      this.state.items.push({
        id: block.id,
        turn_index: block.turnIndex,
        role: block.role,
        type: block.type,
        content_md: contentMd,
        annotation: '',
        selected_at: Date.now(),
      });
      changed = true;
    }
    if (changed) {
      this.afterSelectionChange();
    }
  }

  removeItems(ids: string[]): void {
    const removing = new Set(ids);
    const before = this.state.items.length;
    this.state.items = this.state.items.filter((item) => !removing.has(item.id));
    if (this.state.items.length === before) return;

    ids.forEach((id) => this.findAnnotationBox(id)?.remove());
    this.afterSelectionChange();
  }

  clearAll(): void {
    if (this.state.items.length === 0) return;
    this.state.items = [];
    document.querySelectorAll<HTMLElement>('.td-annotation-box').forEach((box) => box.remove());
    this.afterSelectionChange();
  }

  private onTurnActionClick(turnIndex: number): void {
    const blocks = this.turnBlocks(turnIndex);
    if (blocks.length === 0) return;
    const allSelected = blocks.every((block) => this.isSelected(block.id));
    const rangeIds = this.state.items
      .filter((item) => isRangeItem(item) && item.turn_index === turnIndex)
      .map((item) => item.id);
    if (allSelected) {
      this.removeItems([...blocks.map((block) => block.id), ...rangeIds]);
    } else {
      // 选中整条时，部分摘录已被整段覆盖，移除避免重复
      if (rangeIds.length > 0) this.removeItems(rangeIds);
      this.addBlocks(blocks.filter((block) => !this.isSelected(block.id)).map((block) => block.id));
    }
  }

  private afterSelectionChange(): void {
    this.syncRangeOverlay();
    this.syncAllUi();
    this.layoutOverlay();
    this.pushDrawerState('full');
    this.scheduleSave();
  }

  // ================================================================ 批注
  /**
   * 更新批注。source 用于区分输入来源，避免“正在输入时抽屉列表被整表重建”导致失焦。
   */
  setAnnotation(id: string, text: string, source: 'inline' | 'drawer'): void {
    const item = this.getItem(id);
    if (!item || item.annotation === text) return;
    item.annotation = text;

    const controls = this.controls.get(id);
    const annotate = controls?.querySelector<HTMLElement>('.td-annotate');
    if (annotate) {
      const hasAnnotation = text.trim().length > 0;
      annotate.classList.toggle('td-hidden', !this.isSelected(id) && !hasAnnotation);
      annotate.classList.toggle('td-has-annotation', hasAnnotation);
      annotate.title = hasAnnotation ? '编辑批注（已有批注）' : '添加批注';
    }

    if (source === 'inline') {
      this.drawer.syncAnnotation(id, text);
    } else {
      const textarea = this.findAnnotationBox(id)?.querySelector<HTMLTextAreaElement>('textarea');
      if (textarea && textarea.value !== text) textarea.value = text;
    }

    this.pushDrawerState('annotation');
    this.scheduleSave();
  }

  private findAnnotationBox(id: string): HTMLElement | null {
    return document.querySelector<HTMLElement>(`.td-annotation-box[data-td-for="${id}"]`);
  }

  /**
   * 在已勾选段落下方展开极简批注输入框（纯文本，自动保存）。
   * 同一个元素拆出的多个行块 / 相邻块各自的批注框按顺序依次插在元素之后，不互相覆盖。
   */
  openAnnotationBox(id: string): void {
    const itemForRange = this.getItem(id);
    const block =
      this.blocks.get(id) ??
      (itemForRange && isRangeItem(itemForRange) ? this.blocks.get(itemForRange.source_block_id) : undefined);
    if (!block) return;

    const existing = this.findAnnotationBox(id);
    if (existing) {
      existing.querySelector<HTMLTextAreaElement>('textarea')?.focus();
      return;
    }

    const item = this.getItem(id);
    const box = document.createElement('div');
    box.className = 'td-annotation-box';
    box.dataset.tdUi = 'true';
    box.dataset.tdFor = id;

    const label = document.createElement('div');
    label.className = 'td-annotation-label';
    label.dataset.tdUi = 'true';
    label.textContent = '批注 / 给下游 Agent 的整理指令';

    const textarea = document.createElement('textarea');
    textarea.className = 'td-annotation-input';
    textarea.dataset.tdUi = 'true';
    textarea.rows = 2;
    textarea.placeholder = '例如：作为总论点 / 与第 5 轮合并 / 删掉第一句只留结论';
    textarea.value = item?.annotation ?? '';

    const footer = document.createElement('div');
    footer.className = 'td-annotation-footer';
    footer.dataset.tdUi = 'true';

    const hint = document.createElement('span');
    hint.className = 'td-annotation-hint';
    hint.dataset.tdUi = 'true';
    hint.textContent = '自动保存 · 导出时随片段一并写入';

    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'td-annotation-done';
    done.dataset.tdUi = 'true';
    done.textContent = '完成';

    footer.append(hint, done);
    box.append(label, textarea, footer);

    const autosize = (): void => {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight + 2, 260)}px`;
    };

    const close = (): void => {
      box.remove();
      this.layoutOverlay();
    };

    textarea.addEventListener('input', () => {
      autosize();
      this.setAnnotation(id, textarea.value, 'inline');
    });
    textarea.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault();
        close();
      }
    });
    box.addEventListener('click', (event) => event.stopPropagation());
    box.addEventListener('keydown', (event) => event.stopPropagation());
    done.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      close();
    });

    // 插在元素之后、已有批注框之后（同一元素拆出多个行块时保持打开顺序）
    let anchor: Element = block.element;
    while (anchor.nextElementSibling && anchor.nextElementSibling.classList.contains('td-annotation-box')) {
      anchor = anchor.nextElementSibling;
    }
    anchor.insertAdjacentElement('afterend', box);
    autosize();
    this.layoutOverlay();
    window.requestAnimationFrame(() => {
      textarea.focus();
      this.layoutOverlay();
    });
  }

  // ================================================================ 导出
  private buildMeta(): ExportMeta {
    return {
      source: this.adapter.platform,
      url: location.href,
      conversation_id: this.conversationId === PENDING_CONVERSATION_ID ? '' : this.conversationId,
      title: this.state.title || this.adapter.getConversationTitle(),
      exported_at: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      fidelity_mode: 'strict_extract',
    };
  }

  /** 导出前用页面上的最新内容刷新每个片段的 Markdown 快照（找不到的块用已存快照） */
  private getExportItems(): SelectedItem[] {
    return sortItems(this.state.items).map((item) => {
      const block = this.blocks.get(item.id);
      if (!block) return { ...item };
      try {
        const fresh = this.builder.convertBlock(block);
        return fresh ? { ...item, content_md: fresh } : { ...item };
      } catch {
        return { ...item };
      }
    });
  }

  buildExport(mode: ExportMode): ExportBundle | null {
    const items = this.getExportItems();
    if (items.length === 0) return null;
    const meta = this.buildMeta();

    let text: string;
    let extension: string;
    let suffix: string;
    if (mode === 'clean') {
      text = this.builder.buildClean(meta, items);
      extension = 'md';
      suffix = '-clean';
    } else if (mode === 'agent-pack') {
      text = this.builder.buildAgentPack(meta, items);
      extension = 'md';
      suffix = '-agent-pack';
    } else {
      text = this.builder.buildJson(meta, items);
      extension = 'json';
      suffix = '';
    }

    return {
      text,
      filename: `${this.safeTitle()}-${localDateStamp()}${suffix}.${extension}`,
      mime: MODE_MIME[mode],
    };
  }

  private safeTitle(): string {
    const title = (this.state.title || this.adapter.getConversationTitle() || '采思')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
    return title || '采思';
  }

  async copyMode(mode: ExportMode): Promise<void> {
    const bundle = this.buildExport(mode);
    if (!bundle) {
      this.drawer.toast('还没有勾选任何片段');
      return;
    }
    const ok = await copyToClipboard(bundle.text);
    this.drawer.toast(ok ? `已复制 · ${MODE_LABELS[mode]}` : '复制失败，请改用下载');
  }

  downloadMode(mode: ExportMode): void {
    const bundle = this.buildExport(mode);
    if (!bundle) {
      this.drawer.toast('还没有勾选任何片段');
      return;
    }
    try {
      downloadText(bundle.filename, bundle.text, bundle.mime);
      this.drawer.toast(`已下载 · ${bundle.filename}`);
    } catch (error) {
      console.warn('[采思] 下载失败：', error);
      this.drawer.toast('下载失败，请改用复制');
    }
  }

  /**
   * 直接发送任务到外部 Agent（使用 Agent Pack 严格保真任务包 + 默认模型）：
   * - WorkBuddy：通过任务深链预填输入框（不传 model，使用默认模型），减少复制粘贴；
   * - DSH：桌面端只注册了 `dsh://open`（仅聚焦窗口、不能携带任务），降级为复制任务包 + 唤起窗口。
   */
  async sendTask(target: TaskTarget): Promise<void> {
    const bundle = this.buildExport('agent-pack');
    if (!bundle) {
      this.drawer.toast('还没有勾选任何片段');
      return;
    }
    const text = bundle.text;

    if (target === 'workbuddy') {
      const truncated = text.length > WORKBUDDY_PROMPT_LIMIT;
      // 先唤起协议（同步、保留用户手势），再复制超长任务包
      const launched = openExternalUrl(buildWorkBuddyTaskUrl(text, 'workbuddy-ai'));
      if (truncated) await copyToClipboard(text);
      // 兼容仅注册了 workbuddy:// 的旧版 WorkBuddy：若 1.4s 后页面仍在前台（协议未被接管）再尝试旧协议
      if (launched) {
        window.setTimeout(() => {
          if (document.visibilityState === 'visible' && document.hasFocus()) {
            openExternalUrl(buildWorkBuddyTaskUrl(text, 'workbuddy'));
          }
        }, 1400);
      }
      this.drawer.toast(
        truncated
          ? '已发送到 WorkBuddy（超出 8000 字已截断，完整任务包已复制到剪贴板）'
          : '已发送到 WorkBuddy · 默认模型 · 确认后回车执行',
      );
      return;
    }

    // DSH：桌面端只注册了 dsh://open（仅聚焦窗口，不能携带任务内容）。
    // 顺序很关键：必须**先在页面仍有焦点、且处于点击手势的同步调用栈内**写入剪贴板，
    // 再唤起 DSH。一旦 dsh://open 把窗口切走，页面失焦后 Clipboard API 会以
    // "Document is not focused" 拒绝写入，execCommand('copy') 也会返回 false，
    // 表现就是「DSH 打开了但剪贴板里没有内容」。
    const copiedNow = copyToClipboardSync(text);
    if (copiedNow) {
      const launched = openExternalUrl(buildDshOpenUrl());
      this.drawer.toast(
        launched
          ? `已复制任务包（${text.length} 字）并唤起 DSH：在输入框 Ctrl+V 后回车执行`
          : `未能唤起 DSH：任务包（${text.length} 字）已复制，请手动切换到 DSH 粘贴执行`,
      );
      return;
    }
    // 同步写入被站点策略拦截时，退回异步 Clipboard API（此刻尚未唤起 DSH，页面仍有焦点）
    const copied = await copyToClipboard(text);
    const launched = openExternalUrl(buildDshOpenUrl());
    this.drawer.toast(
      !launched
        ? '未能唤起 DSH：Agent 任务包已复制，请手动切换到 DSH 粘贴执行'
        : copied
          ? '已唤起 DSH 并复制 Agent 任务包：在 DSH 输入框 Ctrl+V 后回车执行'
          : 'DSH 已唤起，但浏览器拒绝了剪贴板写入：请回到抽屉点「复制 Agent Pack」后粘贴执行',
    );
  }

  // ================================================================ 抽屉状态同步
  private pushDrawerState(reason: 'full' | 'annotation' = 'full'): void {
    const items = sortItems(this.state.items);
    const view: DrawerView = {
      platformLabel: this.adapter.displayName,
      conversationTitle: this.state.title || '未命名对话',
      items,
      annotationCount: items.filter((item) => item.annotation.trim().length > 0).length,
      totalBlocks: this.blocks.size,
      selecting: this.selectionMode,
    };
    this.drawer.setState(view, { skipList: reason === 'annotation' });
  }

  // ================================================================ 清理
  /** 切换会话前：移除宿主页面里所有由本插件注入的 UI 与标记（保留抽屉、覆盖层与样式） */
  private unmountHostUi(): void {
    document.querySelectorAll<HTMLElement>('[data-td-ui="true"]').forEach((el) => {
      if (el.id === 'thought-distill-root') return;
      if (el.classList.contains('td-overlay')) return;
      el.remove();
    });
    document.querySelectorAll<HTMLElement>('.td-block, .td-root').forEach((el) => {
      el.classList.remove('td-block', 'td-root', 'td-selected', 'td-line-host');
      delete el.dataset.tdMounted;
      delete el.dataset.tdBlockId;
      delete el.dataset.tdType;
      delete el.dataset.tdRole;
    });
    this.marks.clear();
    this.controls.clear();
    this.turnBars.clear();
    this.rangeGroups.clear();
    if (this.overlay) this.overlay.textContent = '';
    this.hideHoverMark();
  }
}

// ==================================================================== 工具函数
function localDateStamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

interface TextSpan {
  block: BlockDescriptor;
  start: number;
  end: number;
  text: string;
}

/** 元素内参与选区 / 摘录计算的文本节点（排除插件注入的 UI 与批注框） */
function collectTextNodes(root: HTMLElement): Text[] {
  // 4 === NodeFilter.SHOW_TEXT（jsdom 测试环境未必暴露全局 NodeFilter）
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const nodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const text = node as Text;
    if (text.length > 0 && !text.parentElement?.closest('[data-td-ui="true"], .td-annotation-box')) {
      nodes.push(text);
    }
    node = walker.nextNode();
  }
  return nodes;
}

/** 选区边界在 root 纯文本中的字符偏移 */
function textOffsetIn(root: HTMLElement, container: Node, offset: number): number {
  const nodes = collectTextNodes(root);
  if (container.nodeType === Node.TEXT_NODE) {
    let total = 0;
    for (const text of nodes) {
      if (text === container) return total + Math.min(Math.max(offset, 0), text.length);
      total += text.length;
    }
    return total;
  }
  const boundary = root.ownerDocument.createRange();
  try {
    boundary.setStart(container, offset);
    boundary.collapse(true);
  } catch {
    return 0;
  }
  let total = 0;
  for (const text of nodes) {
    try {
      if (typeof boundary.comparePoint === 'function' && boundary.comparePoint(text, 0) >= 0) return total;
    } catch {
      // 比较失败时退回累加
    }
    total += text.length;
  }
  return total;
}

/** 按字符区间 [start, end) 在 root 内构造 DOM Range（用于高亮与取文字） */
function rangeForOffsets(root: HTMLElement, start: number, end: number): Range | null {
  const nodes = collectTextNodes(root);
  let total = 0;
  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;
  for (const text of nodes) {
    const next = total + text.length;
    if (!startNode && start <= next) {
      startNode = text;
      startOffset = Math.max(0, start - total);
    }
    if (!endNode && end <= next) {
      endNode = text;
      endOffset = Math.max(0, end - total);
    }
    total = next;
    if (startNode && endNode) break;
  }
  if (!startNode || !endNode) return null;
  const range = root.ownerDocument.createRange();
  try {
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
  } catch {
    return null;
  }
  return range;
}

/** 行块元素每一行在元素纯文本中的字符区间 */
function lineTextRanges(el: HTMLElement): { start: number; end: number }[] {
  const ranges = getLineRanges(el);
  const result: { start: number; end: number }[] = [];
  let cursor = 0;
  for (const range of ranges) {
    let length = 0;
    for (let i = range.start; i < range.end; i += 1) {
      length += el.childNodes[i]?.textContent?.length ?? 0;
    }
    result.push({ start: cursor, end: cursor + length });
    cursor += length;
  }
  return result;
}

/** 去掉区间首尾空白，空区间返回 null */
function trimSpan(full: string, block: BlockDescriptor, start: number, end: number): TextSpan | null {
  let s = Math.max(0, Math.min(start, full.length));
  let e = Math.max(s, Math.min(end, full.length));
  while (s < e && /\s/.test(full[s] ?? '')) s += 1;
  while (e > s && /\s/.test(full[e - 1] ?? '')) e -= 1;
  if (e <= s) return null;
  return { block, start: s, end: e, text: full.slice(s, e) };
}

function unionRects(a: LayoutRect, b: LayoutRect): LayoutRect {
  const left = Math.min(a.left, b.left);
  const top = Math.min(a.top, b.top);
  const right = Math.max(a.right, b.right);
  const bottom = Math.max(a.bottom, b.bottom);
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}

/**
 * 同步写入剪贴板：用隐藏 textarea + `execCommand('copy')`。
 * 不依赖 Clipboard API 的异步写入与焦点检查，**必须在用户手势的同步调用栈里调用**
 * （例如在唤起外部应用之前），这样即使随后窗口失焦也已经写入完成。
 */
export function copyToClipboardSync(text: string): boolean {
  const host = document.body ?? document.documentElement;
  if (!host || typeof document.execCommand !== 'function') return false;
  const previousFocus = document.activeElement as HTMLElement | null;
  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.dataset.tdUi = 'true';
    // 固定在视口内但不可见，避免部分浏览器对屏幕外元素不执行选区复制
    textarea.style.cssText =
      'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:12px;pointer-events:none;z-index:-1;';
    host.appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea?.remove();
    // 还原宿主页面的输入焦点（避免打断 ChatGPT / Gemini 的输入框）
    if (previousFocus && previousFocus.isConnected) {
      try {
        previousFocus.focus({ preventScroll: true });
      } catch {
        // 忽略宿主元素不可聚焦的情况
      }
    }
  }
}

/** 复制到剪贴板：优先同步写入（对焦点不敏感），失败时退回异步 Clipboard API */
export async function copyToClipboard(text: string): Promise<boolean> {
  if (copyToClipboardSync(text)) return true;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续走兜底方案
  }
  return false;
}

/** 触发浏览器下载（Blob + a[download]，纯本地，不发起任何网络请求） */
export function downloadText(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  anchor.dataset.tdUi = 'true';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
