import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { BlockDescriptor, BlockType, ExportMeta, ExportPayload, SelectedItem } from '../../types';
import { getLineNodes, type BaseAdapter } from '../adapters/base';

/**
 * 严格保真型 Agent 任务包的系统提示词模板（PRD §3，默认且必须使用）。
 * 任何修改都应保持“严格约束 - 违背即失败”这一段的语义不变。
 */
export const AGENT_PACK_SYSTEM_PROMPT = `你是一位严谨的笔记整理助手。请基于下方用户从多轮对话中筛选出的“已选片段”及“批注”，整理成一份逻辑清晰、通顺、便于长期保存的笔记。

【严格约束 - 违背即失败】
1. 忠实原文：严格以“已选片段”为唯一事实与观点来源，不得在所选段落之外补充新知识、新案例、背景铺垫或发散延伸。
2. 禁止灌水：不要添加客套话、总结升华、鸡汤结尾或冗余过渡段；仅在确实存在断句/跳跃时，用最短的连接词或小标题理顺衔接。
3. 批注优先：批注是裁剪与排序指令（如合并、删减某句、调整顺序、指定标题层级），必须严格执行；未在批注中要求扩写的内容，一律保持克制与精炼。
4. 保留细节：代码片段、参数、专有名词、公式与关键结论原样保留，不得擅自改写语义。
5. 输出格式：纯 Markdown 笔记，层级克制，适合直接存入本地知识库。`;

/** 代码文本规范化：统一换行、去掉首尾多余空行，保留内部缩进 */
export function normalizeCodeText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/^\n+/, '')
    .replace(/\s+$/, '');
}

/** 通用 Markdown 收尾：去尾随空格、压缩 3+ 连续换行、去首尾空白 */
function tidyMarkdown(md: string): string {
  return md
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Turndown 列表前缀默认是 `-   ` / `1.  `，统一收敛为 `- ` / `1. `，更接近手写笔记 */
function normalizeListPrefixes(md: string): string {
  return md
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)([-*+])\s{2,}/, '$1$2 ')
        .replace(/^(\s*)(\d+)\.\s{2,}/, '$1$2. '),
    )
    .join('\n');
}

function fenceFor(text: string): string {
  const runs = text.match(/`{3,}/g) ?? [];
  const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
  return '`'.repeat(Math.max(3, longest + 1));
}

function quoteAnnotation(label: string, text: string): string {
  const lines = text.trim().split(/\r?\n/);
  return lines.map((line, index) => (index === 0 ? `> **${label}**：${line}` : `> ${line}`)).join('\n');
}

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    hr: '---',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    fence: '```',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
    br: '\\',
  });
  service.use(gfm);

  // 公式占位元素（由 BaseAdapter.replaceMathNodes 生成）→ 原样输出 LaTeX，不转义
  service.addRule('tdMath', {
    filter: (node) => node.nodeType === 1 && (node as HTMLElement).hasAttribute('data-td-math'),
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const tex = el.textContent ?? '';
      return el.getAttribute('data-td-math') === 'block' ? `\n\n$$${tex}$$\n\n` : `$${tex}$`;
    },
  });

  // 自定义围栏代码块规则：保留语言标识；只取 <code> 文本，天然排除“复制代码”按钮 / 语言标签
  service.addRule('fencedCodeWithLanguage', {
    filter: (node) => node.nodeName === 'PRE',
    replacement: (_content, node) => {
      const pre = node as HTMLElement;
      const code = pre.querySelector('code') ?? pre;
      const language = detectLanguageFromPre(pre, code);
      const text = normalizeCodeText(code.textContent ?? '');
      const fence = fenceFor(text);
      return `\n\n${fence}${language}\n${text}\n${fence}\n\n`;
    },
  });

  return service;
}

/** 嵌套在列表项 / 引用块中的代码块：仅能从 class 推断语言 */
function detectLanguageFromPre(pre: HTMLElement, code: HTMLElement): string {
  const candidates = [code, pre];
  for (const el of candidates) {
    const raw = el.getAttribute('class') ?? '';
    const match = raw.match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+#.-]+)/);
    if (match) return match[1].toLowerCase();
  }
  return '';
}

export class MarkdownBuilder {
  private readonly turndown = createTurndown();

  constructor(private readonly adapter: BaseAdapter) {}

  /**
   * 把页面上的一个内容块转换为规范 Markdown。
   * 流程：cloneNode(true) → 在副本上清洗噪点 / 公式 → Turndown（代码块走专用提取逻辑）。
   * 永远不会修改宿主页面 DOM。
   *
   * 支持三类细分块：
   * - 行块（`lineIndex`）：同一段落 / 列表项里用 `<br>` 或换行拆出的某一行；
   * - 容器自身行内块（`excludeChildIndexes`）：复杂列表项里与子块并列的行内文字；
   * - 普通块：整个元素。
   */
  convertBlock(block: BlockDescriptor): string {
    const { element, type } = block;
    if (block.lineIndex !== undefined) return this.convertLineBlock(block);

    const clone = element.cloneNode(true) as HTMLElement;
    if (block.excludeChildIndexes && block.excludeChildIndexes.length > 0) {
      const children = Array.from(clone.childNodes);
      for (const index of block.excludeChildIndexes) {
        children[index]?.parentNode?.removeChild(children[index]);
      }
    }
    return this.convertElement(clone, element, type);
  }

  /** 克隆副本（已剔除子块 / 已抽取单行）→ 清洗 → Turndown */
  private convertElement(clone: HTMLElement, original: HTMLElement, type: BlockType): string {
    this.adapter.cleanClone(clone);

    if (type === 'code') {
      const markdown = this.convertCodeBlock(original, clone);
      if (markdown !== null) return markdown;
    }

    // 新布局的标题块可能是 <div data-d-component="title">：没有标题标签也没有内嵌标题时，按三级标题输出
    if (type === 'heading' && !/^H[1-6]$/.test(clone.tagName) && !clone.querySelector('h1, h2, h3, h4, h5, h6')) {
      const heading = clone.ownerDocument.createElement('h3');
      while (clone.firstChild) heading.appendChild(clone.firstChild);
      clone = heading;
    }

    let html = clone.outerHTML;
    if (type === 'list_item') {
      html = this.wrapListItem(original, clone);
    }

    const markdown = this.turndown.turndown(html);
    const tidied = tidyMarkdown(markdown);
    return type === 'list_item' || type === 'list' ? normalizeListPrefixes(tidied) : tidied;
  }

  /**
   * 行块转换：只取原元素中该行的节点（不含分隔用的 `<br>`）。
   * 段落行包进 `<p>`；列表项行包进 `<li>` 并沿用原列表的项目符号 / 序号。
   */
  private convertLineBlock(block: BlockDescriptor): string {
    const { element, type } = block;
    const doc = element.ownerDocument;
    const nodes = getLineNodes(element, block.lineIndex ?? 0);

    const holder = doc.createElement('div');
    for (const node of nodes) holder.appendChild(node.cloneNode(true));
    this.adapter.cleanClone(holder);

    let html: string;
    if (type === 'list_item') {
      const li = doc.createElement('li');
      while (holder.firstChild) li.appendChild(holder.firstChild);
      html = this.wrapLineListItem(element, li);
    } else {
      const p = doc.createElement('p');
      while (holder.firstChild) p.appendChild(holder.firstChild);
      html = p.outerHTML;
    }

    const markdown = this.turndown.turndown(html);
    const tidied = tidyMarkdown(markdown);
    return type === 'list_item' ? normalizeListPrefixes(tidied) : tidied;
  }

  private convertCodeBlock(original: HTMLElement, clone: HTMLElement): string | null {
    const pre = clone.tagName === 'PRE' ? clone : clone.querySelector<HTMLElement>('pre');
    if (!pre) return null;
    const code = pre.querySelector<HTMLElement>('code');
    const language = this.adapter.getBlockLanguage(original, pre, code);
    const text = normalizeCodeText((code ?? pre).textContent ?? '');
    if (!text) return null;
    const fence = fenceFor(text);
    return `${fence}${language}\n${text}\n${fence}`;
  }

  /**
   * 单个 <li> 不能脱离列表上下文直接交给 Turndown（会丢项目符号 / 序号）。
   * 这里把它包进临时的 <ul> 或带 start 的 <ol>，保留原始序号。
   */
  private wrapListItem(original: HTMLElement, clone: HTMLElement): string {
    const parent = original.parentElement;
    const doc = original.ownerDocument;
    if (parent && parent.tagName === 'OL') {
      const index = Array.from(parent.children).indexOf(original);
      const startAttr = Number(parent.getAttribute('start') ?? '1');
      const start = (Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1) + Math.max(index, 0);
      const ol = doc.createElement('ol');
      ol.setAttribute('start', String(start));
      ol.appendChild(clone);
      return ol.outerHTML;
    }
    const ul = doc.createElement('ul');
    ul.appendChild(clone);
    return ul.outerHTML;
  }

  /** 行块来自 `<p>`（松散列表项）时，需要顺着最近的 `<li>` 找回列表类型与序号 */
  private wrapLineListItem(original: HTMLElement, li: HTMLElement): string {
    const doc = original.ownerDocument;
    const ownerLi =
      original.tagName === 'LI' ? original : (original.closest('li') as HTMLElement | null);
    const parent = ownerLi?.parentElement ?? null;
    if (ownerLi && parent && parent.tagName === 'OL') {
      const index = Array.from(parent.children).indexOf(ownerLi);
      const startAttr = Number(parent.getAttribute('start') ?? '1');
      const start = (Number.isFinite(startAttr) && startAttr > 0 ? startAttr : 1) + Math.max(index, 0);
      const ol = doc.createElement('ol');
      ol.setAttribute('start', String(start));
      ol.appendChild(li);
      return ol.outerHTML;
    }
    const ul = doc.createElement('ul');
    ul.appendChild(li);
    return ul.outerHTML;
  }

  /** 模式 A：纯净笔记版（Clean MD）——仅所选片段，批注以引用块附在对应段落下方 */
  buildClean(meta: ExportMeta, items: SelectedItem[]): string {
    const blocks: string[] = [];
    const title = meta.title.trim();
    if (title) blocks.push(`# ${title}`);

    for (const item of items) {
      const parts = [item.content_md.trim()];
      const annotation = item.annotation.trim();
      if (annotation) parts.push(quoteAnnotation('批注', annotation));
      blocks.push(parts.join('\n\n'));
    }

    return `${tidyMarkdown(blocks.join('\n\n'))}\n`;
  }

  /** 模式 B：严格保真 Agent 任务包（Agent Pack）——顶部注入禁止扩写约束 + 片段与批注 */
  buildAgentPack(meta: ExportMeta, items: SelectedItem[]): string {
    const renderedItems = items
      .map((item, index) => {
        // 严格按 PRD §3 模板：标题行紧接片段正文，批注引用块前空一行
        const header = `### 片段 ${index + 1}（第 ${item.turn_index} 轮 · ${item.role} · ${item.type}）`;
        const content = item.content_md.trim();
        const annotation = item.annotation.trim();
        const body = `${header}\n${content}`;
        return annotation ? `${body}\n\n${quoteAnnotation('批注/指令', annotation)}` : body;
      })
      .join('\n\n');

    const sourceLabel = this.adapter.platform === 'chatgpt' ? 'ChatGPT' : 'Gemini';
    const lines = [
      AGENT_PACK_SYSTEM_PROMPT,
      '',
      '---',
      `来源平台：${sourceLabel}`,
      `对话标题：${meta.title.trim() || '（未命名对话）'}`,
      `对话链接：${meta.url}`,
      '',
      renderedItems,
    ];
    return `${lines.join('\n')}\n`;
  }

  /** 模式 C：结构化 JSON（标准 Schema，便于本地脚本 / Agent 直接消费） */
  buildJson(meta: ExportMeta, items: SelectedItem[]): string {
    const payload: ExportPayload = {
      meta: {
        source: meta.source,
        url: meta.url,
        conversation_id: meta.conversation_id,
        title: meta.title,
        exported_at: meta.exported_at,
        fidelity_mode: meta.fidelity_mode,
      },
      items: items.map((item) => ({
        id: item.id,
        turn_index: item.turn_index,
        role: item.role,
        type: item.type,
        content_md: item.content_md,
        annotation: item.annotation,
        selected_at: item.selected_at,
      })),
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
  }
}
