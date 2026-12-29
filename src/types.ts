/**
 * ThoughtDistill 全局数据结构与适配器接口定义。
 * 内部状态与 JSON 导出统一使用这里定义的结构（见 PRD §4）。
 */

export type Platform = 'chatgpt' | 'gemini';

export type Role = 'user' | 'assistant';

/** 内容块类型；与导出 JSON 中的 `type` 字段一致 */
export type BlockType =
  | 'paragraph'
  | 'list_item'
  | 'list'
  | 'code'
  | 'table'
  | 'quote'
  | 'heading';

/** 页面上一个可勾选的内容块 */
export interface BlockDescriptor {
  /** 稳定标识：`turn-{turnIndex}-block-{blockIndex}`，同时用于持久化匹配 */
  id: string;
  /** 第几轮对话（从 1 开始） */
  turnIndex: number;
  /** 该轮内第几个内容块（从 1 开始） */
  blockIndex: number;
  role: Role;
  type: BlockType;
  element: HTMLElement;
  /**
   * 同一元素内按 `<br>` 拆出的行块：行序号（0 开始，对应元素 childNodes 分段）与总行数。
   * 用于把「一段话里用换行分出的几个点」拆成可单独勾选的块。
   */
  lineIndex?: number;
  lineCount?: number;
  /**
   * 复杂列表项 / 容器拆出的“自身行内内容”块：需要排除的直接子节点索引
   * （这些子块已经作为独立内容块输出，转换 Markdown 时要从副本中剔除，避免重复）。
   */
  excludeChildIndexes?: number[];
}

/** 页面上一轮对话（一问或一答） */
export interface TurnDescriptor {
  turnIndex: number;
  role: Role;
  /** 承载正文的容器元素（挂载“全选本条”按钮的锚点） */
  contentRoot: HTMLElement;
  /** 整轮对话的外层容器（用于定位、清理） */
  turnElement: HTMLElement;
}

/** 一条已勾选片段（内部状态 + JSON 导出字段） */
export interface SelectedItem {
  id: string;
  turn_index: number;
  role: Role;
  type: BlockType;
  content_md: string;
  annotation: string;
  selected_at: number;
  /**
   * 拖动选取的“部分文字”片段：记录来源块 id 与在块元素纯文本（textContent）中的字符区间 `[range_start, range_end)`。
   * 整段勾选的片段不带这些字段。
   */
  source_block_id?: string;
  range_start?: number;
  range_end?: number;
}

/** 是否为拖动选取的文字区间片段 */
export function isRangeItem(
  item: SelectedItem,
): item is SelectedItem & { source_block_id: string; range_start: number; range_end: number } {
  return (
    typeof item.source_block_id === 'string' &&
    typeof item.range_start === 'number' &&
    typeof item.range_end === 'number'
  );
}

/** 导出元信息（JSON 导出 `meta` 字段） */
export interface ExportMeta {
  source: Platform;
  url: string;
  conversation_id: string;
  title: string;
  exported_at: string;
  fidelity_mode: 'strict_extract';
}

/** 结构化 JSON 导出载荷 */
export interface ExportPayload {
  meta: ExportMeta;
  items: SelectedItem[];
}

/** 单个会话的本地持久化状态（chrome.storage.local，按 platform:conversationId 隔离） */
export interface ConversationState {
  platform: Platform;
  conversation_id: string;
  title: string;
  url: string;
  items: SelectedItem[];
  updated_at: number;
}

export type ExportMode = 'clean' | 'agent-pack' | 'json';

/** 平台适配器接口：站点相关的 DOM 细节全部收敛在实现类中 */
export interface Adapter {
  readonly platform: Platform;
  readonly displayName: string;
  /** 从当前 URL 提取会话 ID；新对话尚未生成 ID 时返回 null */
  getConversationId(): string | null;
  /** 当前对话标题（拿不到时用首条用户消息兜底） */
  getConversationTitle(): string;
  /** 扫描页面，按对话顺序返回所有轮次 */
  getTurns(): TurnDescriptor[];
  /** 收集某一轮内的所有可勾选内容块 */
  collectBlocks(turn: TurnDescriptor): BlockDescriptor[];
  /** 对克隆副本做噪点清洗（原地修改 clone，不影响页面） */
  cleanClone(clone: HTMLElement): void;
  /** 识别代码块语言标识（如 python / json） */
  getBlockLanguage(blockEl: HTMLElement, preEl: HTMLElement, codeEl: HTMLElement | null): string;
}
