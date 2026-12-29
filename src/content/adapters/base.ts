import type {
  Adapter,
  BlockDescriptor,
  BlockType,
  Platform,
  Role,
  TurnDescriptor,
} from '../../types';

/** 每个平台适配器都必须提供的选择器集合（集中定义在各自文件顶部的 SELECTORS 常量中） */
export interface AdapterSelectors {
  /** 内容块候选标签（用于判断“容器里是否还有块级内容”） */
  blockCandidate: string;
  /** 平台特有的噪点选择器（按钮、图标、无障碍隐藏文本等） */
  noise: string[];
}

const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);

/** 直接子节点中可能承载独立内容块的块级标签（用于把“多行 div / 多段落 li”继续拆细） */
const BLOCKISH_TAGS = new Set([
  'DIV',
  'P',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'ASIDE',
  'MAIN',
  'FIGURE',
  'FIGCAPTION',
  'DETAILS',
  'SUMMARY',
  'UL',
  'OL',
  'LI',
  'PRE',
  'TABLE',
  'BLOCKQUOTE',
  'CODE-BLOCK',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
]);

/** 无论哪个平台都应当剔除的噪点（本插件 UI + 常见非正文元素） */
const COMMON_NOISE_SELECTOR = [
  'script',
  'style',
  'noscript',
  'template',
  'button',
  'svg',
  'textarea',
  'input',
  'select',
  '[data-td-ui="true"]',
  '[hidden]',
].join(', ');

/** 从 class / data 属性中提取代码块语言（如 `language-python`、`hljs language-json`） */
export function detectLanguageFromClass(el: Element | null | undefined): string {
  if (!el) return '';
  const dataLang = el.getAttribute('data-language') ?? el.getAttribute('data-lang');
  if (dataLang && /^[A-Za-z0-9_+#.-]+$/.test(dataLang)) return dataLang.toLowerCase();
  const raw = el.getAttribute('class') ?? '';
  const match = raw.match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+#.-]+)/);
  return match ? match[1].toLowerCase() : '';
}

// ==================================================================== 行切分工具
/** 元素直接子节点按 `<br>` 切出的分段（start 含、end 不含，单位为 childNodes 索引） */
export interface LineRange {
  start: number;
  end: number;
}

export function getLineRanges(el: HTMLElement): LineRange[] {
  const ranges: LineRange[] = [];
  const children = el.childNodes;
  let start = 0;
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    if (node.nodeType === 1 && (node as Element).tagName === 'BR') {
      ranges.push({ start, end: i });
      start = i + 1;
    }
  }
  ranges.push({ start, end: children.length });
  return ranges;
}

/** 取某一行的节点（不含分隔用的 `<br>`） */
export function getLineNodes(el: HTMLElement, lineIndex: number): Node[] {
  const range = getLineRanges(el)[lineIndex];
  if (!range) return [];
  const nodes: Node[] = [];
  for (let i = range.start; i < range.end; i += 1) {
    const node = el.childNodes[i];
    if (node && !(node.nodeType === 1 && (node as Element).tagName === 'BR')) nodes.push(node);
  }
  return nodes;
}

export function lineHasContent(el: HTMLElement, lineIndex: number): boolean {
  const nodes = getLineNodes(el, lineIndex);
  if (nodes.length === 0) return false;
  let text = '';
  let media = false;
  for (const node of nodes) {
    text += node.textContent ?? '';
    if (node.nodeType === 1) {
      const element = node as Element;
      if (element.tagName === 'IMG' || element.tagName === 'VIDEO') media = true;
      else if (element.querySelector?.('img, video, .katex, mjx-container, [data-math]')) media = true;
    }
  }
  return text.trim().length > 0 || media;
}

/** 计算某一行在视口中的矩形集合（Range.getClientRects；jsdom 等无布局环境返回空数组） */
export function lineClientRects(el: HTMLElement, lineIndex: number): DOMRect[] {
  const nodes = getLineNodes(el, lineIndex);
  if (nodes.length === 0) return [];
  const doc = el.ownerDocument;
  const range = doc.createRange();
  try {
    range.setStartBefore(nodes[0]);
    range.setEndAfter(nodes[nodes.length - 1]);
  } catch {
    return [];
  }
  if (typeof range.getClientRects !== 'function') return [];
  let rects: DOMRect[] = [];
  try {
    rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 || rect.height > 0);
  } catch {
    rects = [];
  }
  if (rects.length > 0) return rects;
  // 有些内联块（如整行公式）Range 取不到矩形，退回节点自身矩形
  const fallback: DOMRect[] = [];
  for (const node of nodes) {
    if (node.nodeType === 1) {
      const rect = (node as HTMLElement).getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) fallback.push(rect);
    }
  }
  return fallback;
}

/** 点击坐标命中的行序号；找不到矩形时返回 -1 */
export function lineIndexAtPoint(el: HTMLElement, x: number, y: number): number {
  const ranges = getLineRanges(el);
  let best = -1;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ranges.length; i += 1) {
    if (!lineHasContent(el, i)) continue;
    const rects = lineClientRects(el, i);
    for (const rect of rects) {
      if (y >= rect.top - 2 && y <= rect.bottom + 2) {
        if (x >= rect.left - 4 && x <= rect.right + 4) return i;
        const horizontal = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
        if (horizontal < bestDist) {
          bestDist = horizontal;
          best = i;
        }
        continue;
      }
      const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
      const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
      const dist = dy * 1000 + dx;
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    }
  }
  return best;
}

/**
 * 把 CodeMirror 6 编辑器（ChatGPT 2026 新布局的代码块，不再有 `<pre>`）压平成标准的 `<pre><code>`，
 * 这样后续的代码块提取（保留语言标识 / 多行缩进）与 Turndown 规则无需改动。
 * 只在克隆副本上调用，绝不修改宿主页面。
 */
export function flattenCodeMirror(root: HTMLElement): void {
  const editors: HTMLElement[] = [];
  if (root.matches?.('.cm-editor')) editors.push(root);
  root.querySelectorAll<HTMLElement>('.cm-editor').forEach((el) => editors.push(el));
  for (const editor of editors) {
    const doc = editor.ownerDocument;
    const content = editor.querySelector<HTMLElement>('.cm-content');
    const wrapper = editor.closest<HTMLElement>('[data-code-block="true"]');
    const language = (content?.getAttribute('data-language') ?? '').trim().toLowerCase();
    // 1) 代码块外壳上的原始源码属性最保真（不受逐行 DOM 结构影响）
    let text = wrapper?.getAttribute('data-markdown-copy-text') ?? '';
    // 2) 否则按 .cm-line 逐行拼回（每行一个 div，textContent 保留缩进）
    if (!text.trim() && content) {
      text = Array.from(content.querySelectorAll<HTMLElement>('.cm-line'))
        .map((line) => line.textContent ?? '')
        .join('\n');
    }
    if (!text.trim()) {
      editor.remove();
      continue;
    }
    const pre = doc.createElement('pre');
    const code = doc.createElement('code');
    if (language && language !== 'plaintext') {
      pre.setAttribute('data-language', language);
      pre.className = `language-${language}`;
      code.className = `language-${language}`;
    }
    code.textContent = text;
    pre.appendChild(code);
    editor.replaceWith(pre);
  }
}

/**
 * 把克隆副本中的公式节点（KaTeX / MathJax / data-math）替换为带 `data-td-math` 标记的占位元素，
 * 由 MarkdownBuilder 的专用 Turndown 规则输出 `$tex$` / `$$tex$$`（避免 Turndown 对 LaTeX 反斜杠、
 * 下划线做转义，也避免把公式渲染出的双层 DOM 转成乱码）。
 */
export function replaceMathNodes(root: HTMLElement): void {
  const texOf = (el: Element): string => {
    const annotation = el.querySelector('annotation[encoding="application/x-tex"]') ?? el.querySelector('annotation');
    return annotation?.textContent?.trim() ?? '';
  };
  /** 原地把公式节点变成只含 LaTeX 源码的占位元素（清除渲染出的双层 DOM） */
  const markMath = (el: Element, tex: string, display: boolean): void => {
    el.textContent = tex;
    el.setAttribute('data-td-math', display ? 'block' : 'inline');
  };
  const mjxIsBlock = (el: Element): boolean =>
    el.getAttribute('display') === 'true' || el.hasAttribute('data-mjx-display');
  const dataMathIsBlock = (el: Element): boolean =>
    el.getAttribute('data-math-display') === 'true' ||
    el.getAttribute('data-math-mode') === 'display' ||
    el.classList.contains('math-block');

  // 克隆根节点本身可能就是公式容器（例如整块就是一个块级公式），先处理它
  if (root.matches('.katex-display')) {
    const tex = texOf(root);
    if (tex) {
      markMath(root, tex, true);
      return;
    }
  }
  if (root.matches('.katex')) {
    const tex = texOf(root);
    if (tex) {
      markMath(root, tex, false);
      return;
    }
  }
  if (root.matches('mjx-container')) {
    const tex = texOf(root);
    if (tex) {
      markMath(root, tex, mjxIsBlock(root));
      return;
    }
  }
  if (root.hasAttribute('data-math')) {
    const tex = root.getAttribute('data-math')?.trim() ?? '';
    if (tex) {
      markMath(root, tex, dataMathIsBlock(root));
      return;
    }
  }

  // 2026 ChatGPT 新布局：data-math-source 宿主直接携带 TeX 源码（内部 KaTeX 可能没有 annotation），
  // data-math-display 标记展示模式；必须在 .katex 处理之前整体替换，避免只取到内部渲染 DOM
  const mathSourceHosts: HTMLElement[] = [];
  if (root.hasAttribute('data-math-source')) mathSourceHosts.push(root);
  root.querySelectorAll<HTMLElement>('[data-math-source]').forEach((el) => mathSourceHosts.push(el));
  for (const el of mathSourceHosts) {
    const tex = el.getAttribute('data-math-source')?.trim() ?? '';
    if (tex) markMath(el, tex, el.hasAttribute('data-math-display'));
  }

  // 块级公式（KaTeX）先处理，避免内部 .katex 被重复替换
  root.querySelectorAll('.katex-display').forEach((el) => {
    const tex = texOf(el);
    if (tex) markMath(el, tex, true);
  });
  root.querySelectorAll('.katex').forEach((el) => {
    const tex = texOf(el);
    if (tex) markMath(el, tex, false);
  });
  // MathJax v3
  root.querySelectorAll('mjx-container').forEach((el) => {
    const tex = texOf(el);
    if (tex) markMath(el, tex, mjxIsBlock(el));
  });
  // Gemini 等站点直接携带 LaTeX 源码的属性
  root.querySelectorAll('[data-math]').forEach((el) => {
    const tex = el.getAttribute('data-math')?.trim();
    if (tex) markMath(el, tex, dataMathIsBlock(el));
  });
}

interface RawBlock {
  el: HTMLElement;
  type: BlockType;
  lineIndex?: number;
  lineCount?: number;
  excludeChildIndexes?: number[];
}

/**
 * 适配器基类：把“与站点无关”的通用逻辑（内容块切分、克隆清洗、标题兜底、语言识别）
 * 收拢在这里；子类只负责选择器、轮次/角色识别与会话 ID/标题提取。
 */
export abstract class BaseAdapter implements Adapter {
  abstract readonly platform: Platform;
  abstract readonly displayName: string;

  protected abstract readonly selectors: AdapterSelectors;

  // ---------------------------------------------------------------- 子类实现
  abstract getConversationId(): string | null;
  abstract getConversationTitle(): string;
  abstract getTurns(): TurnDescriptor[];

  // ---------------------------------------------------------------- 噪点判断
  protected isNoiseElement(el: Element): boolean {
    if (!(el instanceof HTMLElement)) return false;
    if (el.dataset.tdUi === 'true' || el.closest('[data-td-ui="true"]')) return true;
    for (const selector of this.selectors.noise) {
      try {
        if (el.matches(selector)) return true;
      } catch {
        // 选择器写错时忽略，避免整页扫描中断（便于热修时不至于全挂）
      }
    }
    return false;
  }

  /** 代码块容器识别：默认只认 `<pre>`，Gemini 额外认 `<code-block>` */
  protected matchCodeContainer(el: HTMLElement): HTMLElement | null {
    return el.tagName === 'PRE' ? el : null;
  }

  /** 子类可覆盖：把站点特有容器直接归类为某种块（例如 ChatGPT 新布局的 `[data-d-component="title"]`） */
  protected classifyElement(_el: HTMLElement): BlockType | null {
    return null;
  }

  // ---------------------------------------------------------------- 内容块收集
  collectBlocks(turn: TurnDescriptor): BlockDescriptor[] {
    const found: RawBlock[] = [];
    this.collectChildren(turn.contentRoot, found);
    if (found.length === 0 && this.hasMeaningfulText(turn.contentRoot)) {
      this.pushWithLineSplit(turn.contentRoot, 'paragraph', found);
      if (found.length === 0) found.push({ el: turn.contentRoot, type: 'paragraph' });
    }
    return found.map((entry, index) => {
      const block: BlockDescriptor = {
        id: `turn-${turn.turnIndex}-block-${index + 1}`,
        turnIndex: turn.turnIndex,
        blockIndex: index + 1,
        role: turn.role,
        type: entry.type,
        element: entry.el,
      };
      if (entry.lineIndex !== undefined) {
        block.lineIndex = entry.lineIndex;
        block.lineCount = entry.lineCount;
      }
      if (entry.excludeChildIndexes && entry.excludeChildIndexes.length > 0) {
        block.excludeChildIndexes = entry.excludeChildIndexes;
      }
      return block;
    });
  }

  private collectChildren(parent: HTMLElement, out: RawBlock[]): void {
    const children = Array.from(parent.children) as HTMLElement[];
    for (const el of children) this.collectElement(el, out);
  }

  /** 处理一个候选元素；块级容器会继续向下拆分（多行 / 多要点 / 嵌套列表） */
  private collectElement(el: HTMLElement, out: RawBlock[]): void {
    if (this.isNoiseElement(el)) return;

    const codeContainer = this.matchCodeContainer(el);
    if (codeContainer) {
      out.push({ el: codeContainer, type: 'code' });
      return;
    }

    const classified = this.classifyElement(el);
    if (classified) {
      out.push({ el, type: classified });
      return;
    }

    const tag = el.tagName;
    if (tag === 'UL' || tag === 'OL') {
      const items = Array.from(el.children).filter(
        (child): child is HTMLElement => child.tagName === 'LI' && !this.isNoiseElement(child),
      );
      if (items.length > 0) {
        for (const li of items) this.collectListItem(li, out);
      } else if (el.textContent?.trim()) {
        out.push({ el, type: 'list' });
      }
      return;
    }
    if (tag === 'LI') {
      this.collectListItem(el, out);
      return;
    }
    if (tag === 'TABLE') {
      out.push({ el, type: 'table' });
      return;
    }
    if (tag === 'BLOCKQUOTE') {
      out.push({ el, type: 'quote' });
      return;
    }
    if (HEADING_TAGS.has(tag)) {
      if (el.textContent?.trim()) out.push({ el, type: 'heading' });
      return;
    }
    if (tag === 'P') {
      if (this.hasMeaningfulText(el)) this.pushWithLineSplit(el, 'paragraph', out);
      return;
    }

    // 未知包裹容器：如果它本质上只是“代码块外壳”（语言标签 + 复制按钮 + pre），整体识别为代码块
    if (this.looksLikeCodeWrapper(el)) {
      out.push({ el, type: 'code' });
      return;
    }
    if (this.hasBlockDescendant(el)) {
      this.collectChildren(el, out);
      return;
    }

    // 无已知块级后代，但由多个块级子元素组成（例如“一段话下面几个点”各自是一个 div）
    const blockChildren = this.blockishChildren(el);
    if (blockChildren.length > 0) {
      const excludeIndexes = blockChildren.map((child) => Array.prototype.indexOf.call(el.childNodes, child));
      if (this.hasMeaningfulTextExcluding(el, excludeIndexes)) {
        out.push({ el, type: 'paragraph', excludeChildIndexes: excludeIndexes });
      }
      for (const child of blockChildren) this.collectElement(child, out);
      return;
    }

    // 纯文本容器（例如用户消息里的文本 div）
    if (this.hasMeaningfulText(el)) this.pushWithLineSplit(el, 'paragraph', out);
  }

  /**
   * 列表项：
   * - 普通 li（或只包一个 p 的松散列表项）整体作为一个 list_item；
   * - li 内含多个块级子元素（多个 p、嵌套 ul/ol、代码块等）时，把每个子块与 li 自身的行内内容拆开，
   *   让每个要点都能单独勾选。
   */
  private collectListItem(li: HTMLElement, out: RawBlock[]): void {
    const blockChildren = this.splittableChildren(li);
    if (blockChildren.length === 0) {
      if (this.hasMeaningfulText(li)) this.pushWithLineSplit(li, 'list_item', out);
      return;
    }

    const excludeIndexes = blockChildren.map((child) => Array.prototype.indexOf.call(li.childNodes, child));
    const inlineOnly = this.hasMeaningfulTextExcluding(li, excludeIndexes);

    // 常见松散列表：<li><p>单个要点</p></li> → 保持整体为 list_item（保留项目符号 / 序号）
    if (blockChildren.length === 1 && blockChildren[0].tagName === 'P' && !inlineOnly) {
      const paragraph = blockChildren[0];
      if (!this.hasMeaningfulText(paragraph)) return;
      const lines = this.meaningfulLineIndexes(paragraph);
      if (lines.length >= 2) {
        this.pushLineSplit(paragraph, 'list_item', out);
      } else {
        out.push({ el: li, type: 'list_item' });
      }
      return;
    }

    if (inlineOnly) {
      out.push({ el: li, type: 'list_item', excludeChildIndexes: excludeIndexes });
    }
    for (const child of blockChildren) this.collectElement(child, out);
  }

  /** li / 文本容器里可以直接拆成独立块的块级子元素 */
  private splittableChildren(el: HTMLElement): HTMLElement[] {
    const children = Array.from(el.children) as HTMLElement[];
    return children.filter((child) => {
      if (this.isNoiseElement(child)) return false;
      const tag = child.tagName;
      if (tag === 'UL' || tag === 'OL' || tag === 'PRE' || tag === 'TABLE' || tag === 'BLOCKQUOTE' || tag === 'CODE-BLOCK') {
        return true;
      }
      if (HEADING_TAGS.has(tag) || tag === 'P') return true;
      if (tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
        return this.hasBlockDescendant(child) || this.looksLikeCodeWrapper(child) || this.blockishChildren(child).length > 0;
      }
      return false;
    });
  }

  /** 无已知块级后代时，直接子元素中的块级容器（多行 div 组成的“几个点”） */
  private blockishChildren(el: HTMLElement): HTMLElement[] {
    const children = Array.from(el.children) as HTMLElement[];
    return children.filter(
      (child) => !this.isNoiseElement(child) && BLOCKISH_TAGS.has(child.tagName) && this.hasMeaningfulText(child),
    );
  }

  private meaningfulLineIndexes(el: HTMLElement): number[] {
    const ranges = getLineRanges(el);
    const result: number[] = [];
    ranges.forEach((_, index) => {
      if (lineHasContent(el, index)) result.push(index);
    });
    return result;
  }

  /** 段落 / 文本容器按 `<br>` 拆行：有 2 行及以上有效内容时，每行独立成一个可勾选块 */
  private pushWithLineSplit(el: HTMLElement, type: BlockType, out: RawBlock[]): void {
    const ranges = getLineRanges(el);
    const meaningful = this.meaningfulLineIndexes(el);
    if (meaningful.length >= 2) {
      for (const lineIndex of meaningful) {
        out.push({ el, type, lineIndex, lineCount: ranges.length });
      }
      return;
    }
    out.push({ el, type });
  }

  private pushLineSplit(el: HTMLElement, type: BlockType, out: RawBlock[]): void {
    const ranges = getLineRanges(el);
    const meaningful = this.meaningfulLineIndexes(el);
    for (const lineIndex of meaningful) {
      out.push({ el, type, lineIndex, lineCount: ranges.length });
    }
  }

  private hasBlockDescendant(el: HTMLElement): boolean {
    try {
      return el.querySelector(this.selectors.blockCandidate) !== null;
    } catch {
      return false;
    }
  }

  /**
   * 判断一个非块级容器是否只是代码块外壳：
   * 内部恰好有一个 `<pre>`、没有其他块级内容，且 pre 之外的文本很短（语言标签 / “复制代码”之类）。
   */
  private looksLikeCodeWrapper(el: HTMLElement): boolean {
    if (el.tagName === 'PRE') return false;
    const pres = el.querySelectorAll('pre');
    if (pres.length !== 1) return false;
    const pre = pres[0];
    let otherBlocks = 0;
    try {
      el.querySelectorAll(this.selectors.blockCandidate).forEach((node) => {
        if (node !== pre && !pre.contains(node)) otherBlocks += 1;
      });
    } catch {
      return false;
    }
    if (otherBlocks > 0) return false;

    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('pre, button, svg').forEach((node) => node.remove());
    const leftover = (clone.textContent ?? '').replace(/\s+/g, ' ').trim();
    return leftover.length <= 32;
  }

  // ---------------------------------------------------------------- 克隆清洗
  private noiseSelector(): string {
    return [COMMON_NOISE_SELECTOR, ...this.selectors.noise].join(', ');
  }

  /**
   * 容器是否包含“正文文本”：剔除按钮 / 图标 / 本插件 UI 等噪点后仍有文字或媒体才算数。
   * 用于跳过诸如“只包含一个复制按钮的工具条 div”这类伪段落。
   */
  protected hasMeaningfulText(el: HTMLElement): boolean {
    const raw = el.textContent?.trim() ?? '';
    if (!raw && !el.querySelector('img, video, pre, table')) return false;
    if (raw && !el.querySelector('button, svg, [data-td-ui="true"], [hidden]')) return true;
    const clone = el.cloneNode(true) as HTMLElement;
    try {
      clone.querySelectorAll(this.noiseSelector()).forEach((node) => node.remove());
    } catch {
      clone.querySelectorAll(COMMON_NOISE_SELECTOR).forEach((node) => node.remove());
    }
    return Boolean(clone.textContent?.trim()) || clone.querySelector('img, video, pre, table') !== null;
  }

  /** 排除指定直接子节点后，是否仍包含有意义的行内内容 */
  private hasMeaningfulTextExcluding(el: HTMLElement, excludeIndexes: number[]): boolean {
    const clone = el.cloneNode(true) as HTMLElement;
    const children = Array.from(clone.childNodes);
    for (const index of excludeIndexes) children[index]?.parentNode?.removeChild(children[index]);
    try {
      clone.querySelectorAll(this.noiseSelector()).forEach((node) => node.remove());
    } catch {
      clone.querySelectorAll(COMMON_NOISE_SELECTOR).forEach((node) => node.remove());
    }
    return Boolean(clone.textContent?.trim()) || clone.querySelector('img, video, pre, table') !== null;
  }

  cleanClone(clone: HTMLElement): void {
    // 先把 CodeMirror 代码块压平成 <pre><code>，再做公式替换与噪点清洗
    flattenCodeMirror(clone);
    replaceMathNodes(clone);
    try {
      clone.querySelectorAll(this.noiseSelector()).forEach((node) => node.remove());
    } catch {
      // 单个噪点选择器失效时退回通用清洗，保证导出不崩
      clone.querySelectorAll(COMMON_NOISE_SELECTOR).forEach((node) => node.remove());
    }
  }

  // ---------------------------------------------------------------- 代码语言
  getBlockLanguage(blockEl: HTMLElement, preEl: HTMLElement, codeEl: HTMLElement | null): string {
    return (
      detectLanguageFromClass(codeEl) ||
      detectLanguageFromClass(preEl) ||
      detectLanguageFromClass(blockEl) ||
      ''
    );
  }

  // ---------------------------------------------------------------- 诊断
  /** 诊断信息：页面结构识别情况（供“未识别到内容”时排查；不包含对话正文） */
  collectDiagnostics(): Record<string, unknown> {
    return {
      platform: this.platform,
      url: location.href,
      pageTitle: document.title,
      bodyChildren: document.body?.children.length ?? 0,
    };
  }

  // ---------------------------------------------------------------- 标题兜底
  /** 标题拿不到时，用首条用户提问的前 40 个字兜底（读取前剔除本插件注入的 UI 文本） */
  protected fallbackTitleFromTurns(): string {
    const turns = this.getTurns();
    const firstUser = turns.find((turn) => turn.role === 'user');
    if (!firstUser) return '';
    const clone = firstUser.contentRoot.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('[data-td-ui="true"]').forEach((node) => node.remove());
    const text = clone.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (!text) return '';
    return text.length > 40 ? `${text.slice(0, 40)}…` : text;
  }
}

export type { Role };
