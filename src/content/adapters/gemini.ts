import type { Platform, Role, TurnDescriptor } from '../../types';
import { BaseAdapter, detectLanguageFromClass, type AdapterSelectors } from './base';

/**
 * Gemini Web（gemini.google.com）专用选择器。
 *
 * ⚠️ 前端改版热修入口：Gemini 改版导致勾选框消失或错位时，优先只改这里。
 * Gemini 使用 Angular 自定义元素（user-query / model-response / message-content / code-block）；
 * `turnCandidates` 额外提供 `[data-content-type="modelTurn"]` 作为回复容器的兜底。
 */
interface GeminiSelectors extends AdapterSelectors {
  /** 轮次容器候选（按优先级） */
  turnCandidates: string[];
  userContent: string;
  assistantContent: string;
  codeBlock: string;
  codeLanguageLabel: string;
  title: string;
  genericTitles: readonly string[];
}

export const SELECTORS: GeminiSelectors = {
  /** 一轮对话：用户提问或模型回复；兜底：带 data-content-type 的轮次节点 */
  turnCandidates: ['user-query, model-response', 'user-query, model-response, [data-content-type="modelTurn"]'],
  /** 用户提问正文容器 */
  userContent: '.query-text',
  /** 模型回复正文容器 */
  assistantContent: 'message-content',
  /** 代码块容器（Gemini 用自定义元素包裹语言标签 + pre） */
  codeBlock: 'code-block',
  /** 代码块头部语言标签 */
  codeLanguageLabel: '.code-block-decoration span, .code-block-decoration .code-block-lang, [data-test-id="code-block-language"]',
  /** 对话标题（侧边栏 / 顶栏，可能不存在） */
  title: '.conversation-title, [data-test-id="conversation-title"]',
  /** 标题通用占位值（命中则用首条提问兜底） */
  genericTitles: ['Gemini', 'Google Gemini', 'Google 智能镜头'],
  /** 平台噪点：Angular Material 图标、无障碍隐藏文本、思考面板、回复底部工具栏、代码块装饰条、表格工具条等 */
  noise: [
    'mat-icon',
    '.cdk-visually-hidden',
    '.code-block-decoration',
    '.response-footer',
    '.response-container-footer',
    '.attribution',
    'source-footnote',
    'message-actions',
    '.thoughts-container',
    '.table-footer',
    '.export-sheets-button-container',
    '.copy-button',
    '.mat-mdc-button-touch-target',
    '.mat-mdc-tooltip',
  ],
  blockCandidate: 'p, ul, ol, li, pre, table, blockquote, h1, h2, h3, h4, h5, h6, code-block',
};

export class GeminiAdapter extends BaseAdapter {
  readonly platform: Platform = 'gemini';
  readonly displayName = 'Gemini';

  protected readonly selectors: AdapterSelectors = SELECTORS;

  getConversationId(): string | null {
    // 支持 /app/{id}、/u/0/app/{id}，以及部分版本的 /chat/{id}
    const match =
      location.pathname.match(/\/app\/([A-Za-z0-9_-]+)/) ?? location.pathname.match(/\/chat\/([A-Za-z0-9_-]+)/);
    return match ? match[1] : null;
  }

  getConversationTitle(): string {
    const node = document.querySelector<HTMLElement>(SELECTORS.title);
    const fromNode = node?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    if (fromNode && !SELECTORS.genericTitles.includes(fromNode)) return fromNode;

    const raw = document.title
      .replace(/\s*[-–—|]\s*Gemini\s*$/i, '')
      .replace(/^Gemini\s*[-–—|]\s*/i, '')
      .trim();
    if (raw && !SELECTORS.genericTitles.includes(raw)) return raw;
    return this.fallbackTitleFromTurns();
  }

  getTurns(): TurnDescriptor[] {
    for (const selector of SELECTORS.turnCandidates) {
      let nodes: HTMLElement[];
      try {
        nodes = Array.from(document.querySelectorAll<HTMLElement>(selector));
      } catch {
        continue;
      }
      if (nodes.length === 0) continue;

      // 跳过嵌套在其他候选轮次内的节点（例如 modelTurn 被 model-response 包裹）
      nodes = nodes.filter((node) => !nodes.some((other) => other !== node && other.contains(node)));

      const turns = this.collectTurns(nodes);
      if (turns.length > 0) return turns;
    }
    return [];
  }

  private collectTurns(nodes: HTMLElement[]): TurnDescriptor[] {
    const turns: TurnDescriptor[] = [];
    let sequence = 0;

    for (const turnElement of nodes) {
      const role = this.detectRole(turnElement);
      if (!role) continue;
      sequence += 1;

      const contentRoot =
        role === 'user'
          ? (turnElement.querySelector<HTMLElement>(SELECTORS.userContent) ??
            turnElement.querySelector<HTMLElement>('.query-content') ??
            turnElement)
          : (turnElement.querySelector<HTMLElement>(SELECTORS.assistantContent) ??
            turnElement.querySelector<HTMLElement>('.markdown-main-panel .markdown') ??
            turnElement.querySelector<HTMLElement>('.markdown') ??
            turnElement);

      if (!contentRoot.textContent?.trim() && !contentRoot.querySelector('img, video, pre, table')) continue;

      turns.push({ turnIndex: sequence, role, contentRoot, turnElement });
    }

    return turns;
  }

  private detectRole(el: HTMLElement): Role | null {
    const tag = el.tagName;
    if (tag === 'USER-QUERY') return 'user';
    if (tag === 'MODEL-RESPONSE') return 'assistant';
    // 兜底节点：data-content-type="modelTurn" 视为模型回复
    if (el.getAttribute('data-content-type') === 'modelTurn') return 'assistant';
    return null;
  }

  collectDiagnostics(): Record<string, unknown> {
    const turnCandidates: Record<string, number> = {};
    for (const selector of SELECTORS.turnCandidates) {
      try {
        turnCandidates[selector] = document.querySelectorAll(selector).length;
      } catch {
        turnCandidates[selector] = -1;
      }
    }
    return {
      ...super.collectDiagnostics(),
      turnCandidates,
      userQuery: document.querySelectorAll('user-query').length,
      modelResponse: document.querySelectorAll('model-response').length,
      turns: this.getTurns().length,
    };
  }

  protected override matchCodeContainer(el: HTMLElement): HTMLElement | null {
    if (el.tagName === 'CODE-BLOCK') return el;
    return super.matchCodeContainer(el);
  }

  getBlockLanguage(blockEl: HTMLElement, preEl: HTMLElement, codeEl: HTMLElement | null): string {
    const fromClass =
      detectLanguageFromClass(codeEl) || detectLanguageFromClass(preEl) || detectLanguageFromClass(blockEl);
    if (fromClass) return fromClass;

    const label = blockEl.querySelector<HTMLElement>(SELECTORS.codeLanguageLabel);
    const text = label?.textContent?.trim() ?? '';
    if (/^[A-Za-z0-9_+#.-]{1,24}$/.test(text) && !/^copy/i.test(text)) return text.toLowerCase();
    return '';
  }
}
