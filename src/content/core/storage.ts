import type { ConversationState, Platform, SelectedItem } from '../../types';

/** 存储 Key 前缀；实际 Key 为 `td:{platform}:{conversationId}` */
export const STORAGE_KEY_PREFIX = 'td:';

/** 最近一次扫描诊断的存储 Key（仅计数与布局类型，不含对话正文；用于排查“识别不到内容”） */
export const DIAGNOSTICS_KEY = 'td:diag:last';

export function conversationKey(platform: Platform, conversationId: string): string {
  return `${STORAGE_KEY_PREFIX}${platform}:${conversationId}`;
}

/**
 * 从 `turn-3-block-2`（整段）或 `turn-3-block-2::r12-30`（拖动摘录）这类 id 中解析排序用的位置。
 * 同一块内整段在前，拖动摘录按起始字符位置排序。
 */
export function parseItemOrder(id: string): { turnIndex: number; blockIndex: number; rangeStart: number } {
  const match = id.match(/^turn-(\d+)-block-(\d+)(?:::r(\d+)-(\d+))?$/);
  if (!match) return { turnIndex: Number.MAX_SAFE_INTEGER, blockIndex: Number.MAX_SAFE_INTEGER, rangeStart: Number.MAX_SAFE_INTEGER };
  return {
    turnIndex: Number(match[1]),
    blockIndex: Number(match[2]),
    rangeStart: match[3] !== undefined ? Number(match[3]) : -1,
  };
}

/** 按对话顺序（轮次 → 块序号 → 摘录起点）排序；顺序与勾选先后无关，始终还原原文脉络 */
export function sortItems(items: SelectedItem[]): SelectedItem[] {
  return [...items].sort((a, b) => {
    const oa = parseItemOrder(a.id);
    const ob = parseItemOrder(b.id);
    if (oa.turnIndex !== ob.turnIndex) return oa.turnIndex - ob.turnIndex;
    if (oa.blockIndex !== ob.blockIndex) return oa.blockIndex - ob.blockIndex;
    if (oa.rangeStart !== ob.rangeStart) return oa.rangeStart - ob.rangeStart;
    return a.selected_at - b.selected_at;
  });
}

function isConversationState(value: unknown): value is ConversationState {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ConversationState>;
  return (
    (candidate.platform === 'chatgpt' || candidate.platform === 'gemini') &&
    typeof candidate.conversation_id === 'string' &&
    Array.isArray(candidate.items)
  );
}

/**
 * chrome.storage.local 封装：按 `{platform}:{conversationId}` 隔离，绝不串会话。
 * 所有方法都吞掉异常（例如扩展热更新后的 “Extension context invalidated”），避免影响页面。
 */
export class SelectionStorage {
  async load(platform: Platform, conversationId: string): Promise<ConversationState | null> {
    const key = conversationKey(platform, conversationId);
    try {
      const result = await chrome.storage.local.get(key);
      const raw: unknown = result[key];
      return isConversationState(raw) ? raw : null;
    } catch (error) {
      console.warn('[采思] 读取本地状态失败：', error);
      return null;
    }
  }

  async save(state: ConversationState): Promise<void> {
    const key = conversationKey(state.platform, state.conversation_id);
    try {
      await chrome.storage.local.set({ [key]: state });
    } catch (error) {
      console.warn('[采思] 保存本地状态失败：', error);
    }
  }

  async remove(platform: Platform, conversationId: string): Promise<void> {
    const key = conversationKey(platform, conversationId);
    try {
      await chrome.storage.local.remove(key);
    } catch (error) {
      console.warn('[采思] 删除本地状态失败：', error);
    }
  }

  /**
   * 新对话从“pending”跳转到真实会话 ID 时迁移已选内容，避免丢失。
   * 若目标会话已有数据则按 id 合并（目标优先，补齐来源中缺失的项）。
   */
  async migrate(platform: Platform, fromId: string, toId: string): Promise<void> {
    if (!fromId || !toId || fromId === toId) return;
    const from = await this.load(platform, fromId);
    if (!from) return;
    if (from.items.length === 0) {
      await this.remove(platform, fromId);
      return;
    }
    const existing = await this.load(platform, toId);
    const mergedItems = existing ? [...existing.items] : [];
    const seen = new Set(mergedItems.map((item) => item.id));
    for (const item of from.items) {
      if (!seen.has(item.id)) {
        mergedItems.push(item);
        seen.add(item.id);
      }
    }
    await this.save({
      platform,
      conversation_id: toId,
      title: existing?.title || from.title,
      url: existing?.url || from.url,
      items: mergedItems,
      updated_at: Date.now(),
    });
    await this.remove(platform, fromId);
  }

  /** 记录最近一次扫描诊断（只在内容变化时写入，不含对话正文，便于真实环境排查） */
  async saveDiagnostics(summary: Record<string, unknown>): Promise<void> {
    try {
      await chrome.storage.local.set({ [DIAGNOSTICS_KEY]: summary });
    } catch {
      // 诊断写入失败不影响主流程
    }
  }

  /** 读取所有已保存会话（popup 统计用） */
  async listAll(): Promise<ConversationState[]> {
    try {
      const all = await chrome.storage.local.get(null);
      return Object.entries(all)
        .filter(([key]) => key.startsWith(STORAGE_KEY_PREFIX))
        .map(([, value]) => value)
        .filter(isConversationState);
    } catch (error) {
      console.warn('[采思] 读取全部状态失败：', error);
      return [];
    }
  }
}
