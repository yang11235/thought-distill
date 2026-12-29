import type { BlockType, Platform, Role, TurnDescriptor } from '../../types';
import { BaseAdapter, detectLanguageFromClass, type AdapterSelectors } from './base';

/**
 * ChatGPT Web（chatgpt.com / chat.openai.com）专用选择器。
 *
 * ⚠️ 前端改版热修入口：ChatGPT 改版导致勾选框消失或错位时，优先只改这里。
 * 所有站点相关的 DOM 细节（轮次容器、正文容器、噪点）都集中在 SELECTORS 中。
 *
 * 当前同时支持两套布局：
 * - 旧布局（2025 及以前）：`article[data-testid="conversation-turn-N"]` + `[data-message-author-role]` + `.markdown`；
 * - 2026 新布局（Chat / Work 灰度，已移除上述两个属性）：消息单元 `[data-content-search-unit-key="fallback-turn-N:M:user|assistant"]`，
 *   助手正文 `[data-markdown-text-style="assistant-message"]`，用户气泡 `[data-user-message-bubble="true"]`，
 *   内容块 `data-d-component="text|math|code|title"` / `data-d-block`，代码块为 CodeMirror（无 `<pre>`）。
 * 两套布局的候选选择器均为多级兜底：按顺序尝试，命中即用。
 */
interface ChatGPTSelectors extends AdapterSelectors {
  /** 旧布局轮次容器候选（按优先级）；`[data-message-author-role]` 为最后一档 */
  turnCandidates: string[];
  /** 任意 article 兜底（新布局优先于这两档，避免误抓侧栏 / 广告里的 article） */
  fallbackTurnCandidates: string[];
  /** 2026 新布局：单条消息单元（属性值以 `:user` / `:assistant` 结尾） */
  unitCandidates: string[];
  /** 2026 新布局：轮次包裹元素（内含用户与助手两个消息单元） */
  turnWrapperCandidates: string[];
  /** 2026 新布局：角色标签（sr-only h4，`data-conversation-role="user|assistant"`） */
  roleLabel: string;
  /** 2026 新布局：代码块容器（CodeMirror 编辑器，没有 `<pre>`） */
  codeBlockContainer: string;
  /** 2026 新布局：标题块容器 */
  headingBlock: string;
  /** 旧布局：轮次内的消息节点（带角色属性） */
  message: string;
  /** 助手回复正文容器候选（新布局优先） */
  assistantContentCandidates: string[];
  /** 用户提问正文容器候选（新布局优先） */
  userContentCandidates: string[];
  /** 代码块外壳内的语言标签（可选） */
  codeLanguageLabel: string;
  /** 标题可能出现的通用占位值（命中则用首条提问兜底） */
  genericTitles: readonly string[];
}

export const SELECTORS: ChatGPTSelectors = {
  // 旧布局：<article data-testid="conversation-turn-N">，属性选择器与标签无关
  turnCandidates: [
    '[data-testid^="conversation-turn-"]',
    '[data-testid^="conversation-turn"]',
    '[data-message-author-role]',
  ],
  fallbackTurnCandidates: ['article[data-testid]', 'main article'],
  // 2026 新布局：消息单元 / 轮次包裹
  unitCandidates: ['[data-content-search-unit-key]', '[data-chatgpt-search-unit-key]'],
  turnWrapperCandidates: ['[data-turn-key]'],
  roleLabel: '[data-conversation-role]',
  codeBlockContainer: '[data-code-block="true"], [data-d-component="code"]',
  headingBlock: '[data-d-component="title"]',
  /** 旧布局轮次内的消息节点（带角色属性） */
  message: '[data-message-author-role]',
  /** 助手回复正文容器：新布局 `[data-markdown-text-style="assistant-message"]`，旧布局 `.markdown` / `.prose` */
  assistantContentCandidates: [
    '[data-markdown-text-style="assistant-message"]',
    '.markdown',
    '.markdown-body',
    '.prose',
    '[class*="markdown"]',
  ],
  /** 用户提问正文容器：新布局 `[data-user-message-bubble]`，旧布局 `.whitespace-pre-wrap` */
  userContentCandidates: [
    '[data-user-message-bubble="true"]',
    '[data-user-message-bubble]',
    '.whitespace-pre-wrap',
    '[data-message-content]',
  ],
  /** 代码块外壳内的语言标签（可选） */
  codeLanguageLabel: 'pre > div:first-child > div:first-child, pre > div:first-child > span:first-child',
  /** 标题可能出现的通用占位值（命中则用首条提问兜底） */
  genericTitles: ['ChatGPT', 'New chat', '新聊天', '新对话'],
  /** 平台噪点：无障碍隐藏文本、回复操作按钮、公式渲染冗余层、新布局代码块预览等 */
  noise: [
    '.sr-only',
    '.katex-html',
    '.citation-aria-hidden',
    '[data-testid="copy-turn-action-button"]',
    '[data-testid="good-response-turn-action-button"]',
    '[data-testid="bad-response-turn-action-button"]',
    '[data-testid="voice-play-turn-action-button"]',
    '[data-testid="share-turn-action-button"]',
    '[data-testid="turn-action-button"]',
    '[data-testid$="action-button"]',
    // ---- 2026 新布局噪点 ----
    '[data-conversation-role]',
    '[data-code-block-preview]',
    '[data-markdown-copy="exclude"]',
    '.cm-tooltip',
    '.cm-panels',
    '.cm-announced',
  ],
  blockCandidate:
    'p, ul, ol, li, pre, table, blockquote, h1, h2, h3, h4, h5, h6, [data-d-block], [data-code-block="true"], [data-d-component="code"], [data-d-component="title"]',
};

/** 对话区滚动容器（切换会话瞬间可能同时存在隐藏的旧容器与可见的新容器） */
const THREAD_SCROLL_CONTAINER = '.thread-scroll-container';

export class ChatGPTAdapter extends BaseAdapter {
  readonly platform: Platform = 'chatgpt';
  readonly displayName = 'ChatGPT';

  protected readonly selectors: AdapterSelectors = SELECTORS;

  getConversationId(): string | null {
    // 支持 /c/{id} 与 /g/{gpt-id}/c/{id}
    const match = location.pathname.match(/\/c\/([A-Za-z0-9_-]+)/);
    return match ? match[1] : null;
  }

  getConversationTitle(): string {
    const raw = document.title
      .replace(/\s*[-–—|]\s*ChatGPT\s*$/i, '')
      .replace(/^ChatGPT\s*[-–—|]\s*/i, '')
      .trim();
    if (raw && !SELECTORS.genericTitles.includes(raw)) return raw;
    return this.fallbackTitleFromTurns();
  }

  getTurns(): TurnDescriptor[] {
    // 1) 旧布局：conversation-turn-N / data-message-author-role
    for (const selector of SELECTORS.turnCandidates) {
      const turns = this.turnsFromLegacySelector(selector);
      if (turns.length > 0) return turns;
    }

    // 2) 2026 新布局（Chat / Work）：消息单元 / 轮次包裹 / 正文容器
    const modern = this.collectModernTurns();
    if (modern.length > 0) return modern;

    // 3) 最后一档兜底：任意带 testid 的 article / main 里的 article
    for (const selector of SELECTORS.fallbackTurnCandidates) {
      const turns = this.turnsFromLegacySelector(selector);
      if (turns.length > 0) return turns;
    }
    return [];
  }

  // ---------------------------------------------------------------- 旧布局
  private turnsFromLegacySelector(selector: string): TurnDescriptor[] {
    let nodes: HTMLElement[];
    try {
      nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
    } catch {
      return [];
    }
    if (nodes.length === 0) return [];

    // 跳过嵌套在其他候选轮次内的节点（例如兜底选择器同时命中了外层与内层）
    nodes = nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));
    nodes = this.filterActiveConversation(nodes);
    return this.collectTurns(nodes);
  }

  private collectTurns(nodes: HTMLElement[]): TurnDescriptor[] {
    const turns: TurnDescriptor[] = [];
    let sequence = 0;

    for (const turnElement of nodes) {
      sequence += 1;
      const matched = turnElement.matches(SELECTORS.message)
        ? turnElement
        : turnElement.querySelector<HTMLElement>(SELECTORS.message);

      // 角色识别：优先 data-message-author-role；新版改版若去掉该属性，则按节点自身属性 / 内容特征推断
      let role = this.roleFromAttr(matched ?? turnElement);
      let message: HTMLElement | null = matched;
      if (!role) {
        const inferred = this.inferRole(turnElement);
        if (!inferred) continue;
        role = inferred;
        if (!message) message = turnElement;
      }
      if (!message) continue;

      const contentRoot = this.findContentRoot(message, role);
      if (!contentRoot.textContent?.trim() && !contentRoot.querySelector('img, video, pre, table')) continue;

      // 优先使用 ChatGPT 自带的轮次编号（对虚拟列表 / 折叠更稳定），拿不到再退化为顺序号
      const testId = turnElement.getAttribute('data-testid') ?? '';
      const parsed = Number(testId.match(/conversation-turn-(\d+)/)?.[1] ?? Number.NaN);
      const turnIndex = Number.isFinite(parsed) && parsed > 0 ? parsed : sequence;

      turns.push({ turnIndex, role, contentRoot, turnElement });
    }

    return turns;
  }

  // ---------------------------------------------------------------- 2026 新布局
  private collectModernTurns(): TurnDescriptor[] {
    const unitSelector = SELECTORS.unitCandidates.join(', ');
    let units = this.queryActive<HTMLElement>(unitSelector);

    if (units.length === 0) {
      // 退一档：轮次包裹 [data-turn-key] 内找消息单元，找不到再找助手正文 / 用户气泡
      const wrappers = this.queryActive<HTMLElement>(SELECTORS.turnWrapperCandidates.join(', '));
      const fromWrappers: HTMLElement[] = [];
      for (const wrapper of wrappers) {
        const inner = Array.from(wrapper.querySelectorAll<HTMLElement>(unitSelector));
        if (inner.length > 0) {
          fromWrappers.push(...inner);
          continue;
        }
        const contentUnits = Array.from(
          wrapper.querySelectorAll<HTMLElement>(
            `${SELECTORS.assistantContentCandidates[0]}, ${SELECTORS.userContentCandidates[0]}`,
          ),
        );
        fromWrappers.push(...contentUnits);
      }
      units = fromWrappers;
    }

    if (units.length === 0) {
      // 再退一档：直接拿助手正文容器 / 用户气泡当消息
      units = this.queryActive<HTMLElement>(
        `${SELECTORS.assistantContentCandidates[0]}, ${SELECTORS.userContentCandidates[0]}`,
      );
    }

    if (units.length === 0) return [];
    units = this.uniqueUnits(units);

    const turns: TurnDescriptor[] = [];
    let sequence = 0;
    for (const unit of units) {
      const role = this.roleOfModernUnit(unit);
      if (!role) continue;
      const contentRoot = this.contentRootOfModernUnit(unit, role);
      if (!this.hasMeaningfulContent(contentRoot)) continue;
      sequence += 1;
      // 新布局的 fallback-turn-N 只在当前渲染窗口内计数（虚拟化时从 0 重排），
      // 因此这里按文档顺序编号，保证块 ID 唯一且顺序与页面一致
      turns.push({ turnIndex: sequence, role, contentRoot, turnElement: unit });
    }
    return turns;
  }

  /** 去掉被其他候选包含的外层包裹节点；外层与内层都带角色后缀时保留内层（更贴近单条消息） */
  private uniqueUnits(units: HTMLElement[]): HTMLElement[] {
    const hasRoleSuffix = (el: HTMLElement): boolean => {
      const key = el.getAttribute('data-content-search-unit-key') ?? el.getAttribute('data-chatgpt-search-unit-key') ?? '';
      return /:(user|assistant)$/i.test(key);
    };
    return units.filter((node) => !units.some((other) => other !== node && node.contains(other) && hasRoleSuffix(other)));
  }

  private roleOfModernUnit(unit: HTMLElement): Role | null {
    // 1) 单元 key 后缀：fallback-turn-N:M:user / :assistant
    const key =
      unit.getAttribute('data-content-search-unit-key') ?? unit.getAttribute('data-chatgpt-search-unit-key') ?? '';
    const keyRole = key.match(/:(user|assistant)$/i)?.[1]?.toLowerCase();
    if (keyRole === 'user' || keyRole === 'assistant') return keyRole;

    // 2) data-turn / data-role 属性
    const turnAttr = unit.getAttribute('data-turn') ?? unit.getAttribute('data-role');
    if (turnAttr === 'user' || turnAttr === 'assistant') return turnAttr;

    // 3) 角色标签 h4[data-conversation-role]
    const label = unit.matches(SELECTORS.roleLabel) ? unit : unit.querySelector<HTMLElement>(SELECTORS.roleLabel);
    const labelRole = label?.getAttribute('data-conversation-role') ?? label?.getAttribute('data-role');
    if (labelRole === 'user' || labelRole === 'assistant') return labelRole;

    // 4) 结构线索：用户气泡 / 助手正文容器
    const bubbleSelector = SELECTORS.userContentCandidates[0];
    if (unit.matches(bubbleSelector) || unit.querySelector(bubbleSelector)) return 'user';
    const assistantSelector = SELECTORS.assistantContentCandidates[0];
    if (unit.matches(assistantSelector) || unit.querySelector(assistantSelector)) return 'assistant';

    // 5) 最后按 class / 内容特征推断
    return this.inferRole(unit);
  }

  private contentRootOfModernUnit(unit: HTMLElement, role: Role): HTMLElement {
    const candidates = role === 'assistant' ? SELECTORS.assistantContentCandidates : SELECTORS.userContentCandidates;
    for (const selector of candidates) {
      try {
        if (unit.matches(selector) && this.hasMeaningfulContent(unit)) return unit;
        const found = unit.querySelector<HTMLElement>(selector);
        if (found && this.hasMeaningfulContent(found)) return found;
      } catch {
        // 忽略无效选择器，继续尝试下一档
      }
    }
    return unit;
  }

  private hasMeaningfulContent(el: HTMLElement): boolean {
    if (el.textContent?.trim()) return true;
    return (
      el.querySelector('img, video, pre, table, .katex, [data-math-source], .cm-editor, [data-code-block="true"]') !==
      null
    );
  }

  /** 只在当前活跃的对话滚动容器内取节点：切换会话瞬间旧容器（隐藏，clientHeight 0）会被排除 */
  private queryActive<T extends HTMLElement>(selector: string): T[] {
    let nodes: T[];
    try {
      nodes = Array.from(document.querySelectorAll<T>(selector));
    } catch {
      return [];
    }
    return this.filterActiveConversation(nodes);
  }

  private filterActiveConversation<T extends HTMLElement>(nodes: T[]): T[] {
    if (nodes.length === 0) return nodes;
    let containers: HTMLElement[] = [];
    try {
      containers = Array.from(document.querySelectorAll<HTMLElement>(THREAD_SCROLL_CONTAINER));
    } catch {
      return nodes;
    }
    if (containers.length < 2) return nodes;
    const visible = containers.filter((container) => container.clientHeight > 0);
    // jsdom 等无布局环境下所有容器 clientHeight 都是 0：此时不做过滤
    if (visible.length === 0 || visible.length === containers.length) return nodes;
    const kept = nodes.filter((node) => visible.some((container) => container.contains(node)));
    return kept.length > 0 ? kept : nodes;
  }

  // ---------------------------------------------------------------- 角色 / 正文
  private roleFromAttr(el: Element | null): Role | null {
    const value =
      el?.getAttribute('data-message-author-role') ??
      el?.getAttribute('data-author-role') ??
      el?.getAttribute('data-role') ??
      null;
    return value === 'user' || value === 'assistant' ? value : null;
  }

  /** 改版兜底：没有角色属性时，按 class 线索或正文特征判断是用户提问还是助手回复 */
  private inferRole(el: HTMLElement): Role | null {
    const fromAttr = this.roleFromAttr(el);
    if (fromAttr) return fromAttr;

    const classText = `${el.className ?? ''} ${el.getAttribute('data-testid') ?? ''}`;
    if (/\b(user|human)\b|user-message|user-turn/i.test(classText)) return 'user';
    if (/assistant|model-response|ai-message|bot-message/i.test(classText)) return 'assistant';

    if (
      el.querySelector(
        '.markdown, .markdown-body, .prose, [class*="markdown"], pre, table, [data-markdown-text-style="assistant-message"], [data-d-block], .cm-editor',
      )
    ) {
      return 'assistant';
    }
    if (el.querySelector('.whitespace-pre-wrap, [data-message-content], [data-user-message-bubble]')) return 'user';
    return null;
  }

  private findContentRoot(message: HTMLElement, role: Role): HTMLElement {
    const candidates = role === 'assistant' ? SELECTORS.assistantContentCandidates : SELECTORS.userContentCandidates;
    for (const selector of candidates) {
      try {
        const found = message.querySelector<HTMLElement>(selector);
        if (found && (found.textContent?.trim() || found.querySelector('img, video, pre, table'))) return found;
      } catch {
        // 忽略无效选择器，继续尝试下一档
      }
    }
    return message;
  }

  // ---------------------------------------------------------------- 新布局块识别
  protected override matchCodeContainer(el: HTMLElement): HTMLElement | null {
    if (el.tagName === 'PRE') return el;
    try {
      if (el.matches(SELECTORS.codeBlockContainer)) return el;
    } catch {
      // 忽略无效选择器
    }
    return null;
  }

  protected override classifyElement(el: HTMLElement): BlockType | null {
    try {
      if (el.matches(SELECTORS.headingBlock)) return el.textContent?.trim() ? 'heading' : null;
    } catch {
      // 忽略无效选择器
    }
    return null;
  }

  getBlockLanguage(blockEl: HTMLElement, preEl: HTMLElement, codeEl: HTMLElement | null): string {
    const fromClass =
      detectLanguageFromClass(codeEl) || detectLanguageFromClass(preEl) || detectLanguageFromClass(blockEl);
    if (fromClass) return fromClass;

    // 新布局：CodeMirror 的 .cm-content[data-language]
    const cmLanguage = blockEl.querySelector<HTMLElement>('.cm-content')?.getAttribute('data-language')?.trim();
    if (cmLanguage && /^[A-Za-z0-9_+#.-]+$/.test(cmLanguage)) return cmLanguage.toLowerCase();

    // 兜底：读取代码块头部里的语言标签（形如 “python”）
    const label = blockEl.querySelector<HTMLElement>(SELECTORS.codeLanguageLabel) ?? preEl.querySelector<HTMLElement>('div:first-child');
    const text = label?.textContent?.trim() ?? '';
    if (/^[A-Za-z0-9_+#.-]{1,24}$/.test(text) && !/^copy/i.test(text)) return text.toLowerCase();
    return '';
  }

  // ---------------------------------------------------------------- 诊断
  collectDiagnostics(): Record<string, unknown> {
    const count = (selector: string): number => {
      try {
        return document.querySelectorAll(selector).length;
      } catch {
        return -1;
      }
    };
    const turnCandidates: Record<string, number> = {};
    for (const selector of [...SELECTORS.turnCandidates, ...SELECTORS.fallbackTurnCandidates]) {
      turnCandidates[selector] = count(selector);
    }
    const roles: Record<string, number> = {};
    document.querySelectorAll('[data-message-author-role]').forEach((el) => {
      const role = el.getAttribute('data-message-author-role') ?? '(empty)';
      roles[role] = (roles[role] ?? 0) + 1;
    });
    const assistantRoots: Record<string, number> = {};
    for (const selector of SELECTORS.assistantContentCandidates) {
      assistantRoots[selector] = count(selector);
    }
    const modern = {
      unitKeys: count(SELECTORS.unitCandidates.join(', ')),
      turnWrappers: count(SELECTORS.turnWrapperCandidates.join(', ')),
      assistantStyled: count('[data-markdown-text-style="assistant-message"]'),
      userBubbles: count('[data-user-message-bubble]'),
      dataBlocks: count('[data-d-block]'),
      codeMirrors: count('.cm-editor'),
      dataMathSource: count('[data-math-source]'),
      threadContainers: count(THREAD_SCROLL_CONTAINER),
    };
    const legacyHits = (turnCandidates[SELECTORS.turnCandidates[0]] ?? 0) + (roles.user ?? 0) + (roles.assistant ?? 0);
    const modernHits = modern.unitKeys + modern.turnWrappers + modern.assistantStyled + modern.userBubbles;
    const layout = legacyHits > 0 ? 'legacy' : modernHits > 0 ? 'modern' : 'unknown';
    return {
      ...super.collectDiagnostics(),
      layout,
      turnCandidates,
      roles,
      assistantRoots,
      modern,
      turns: this.getTurns().length,
    };
  }
}
