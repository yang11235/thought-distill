import type { ExportMode, SelectedItem } from '../../types';

export interface DrawerView {
  platformLabel: string;
  conversationTitle: string;
  items: SelectedItem[];
  annotationCount: number;
  totalBlocks: number;
  /** 是否处于“选择模式”（点击浮窗开启：页面显示勾选控件，点击段落本体即可选取） */
  selecting: boolean;
}

export type TaskTarget = 'workbuddy' | 'dsh';

export interface DrawerCallbacks {
  onRemove: (id: string) => void;
  onAnnotationChange: (id: string, text: string) => void;
  onClear: () => void;
  onCopy: (mode: ExportMode) => void;
  onDownload: (mode: ExportMode) => void;
  /** 浮窗「开始选择」：进入选择模式（点击段落 / 句子即可选取） */
  onStartSelecting: () => void;
  /** 浮窗「完成」：退出选择模式并打开面板查看 / 导出 */
  onFinishSelecting: () => void;
  /** 浮窗「取消」：放弃本次选择模式（已选内容保留，不打开面板） */
  onCancelSelecting: () => void;
  /** 抽屉里的“开始选择 / 完成选择”按钮 */
  onToggleSelecting: () => void;
  /** 直接把 Agent 任务包发送到 WorkBuddy / DSH */
  onSendTask: (target: TaskTarget) => void;
  /** 复制页面结构诊断信息（未识别到内容时排查用） */
  onCopyDiagnostics: () => void;
}

export interface DrawerStateOptions {
  /** 仅编辑批注时跳过列表重建，避免正在输入的 textarea 失焦 */
  skipList?: boolean;
}

const TYPE_LABELS: Record<string, string> = {
  paragraph: '段落',
  list_item: '列表项',
  list: '列表',
  code: '代码块',
  table: '表格',
  quote: '引用',
  heading: '标题',
};

const ROLE_LABELS: Record<string, string> = {
  assistant: 'AI',
  user: '我',
};

const DRAWER_CSS = `
:host {
  --td-bg: #ffffff;
  --td-bg-soft: #f5f6fa;
  --td-bg-hover: #eef0f6;
  --td-border: #e5e7eb;
  --td-text: #1f2937;
  --td-text-soft: #6b7280;
  --td-text-faint: #9ca3af;
  --td-accent: #6366f1;
  --td-accent-strong: #4f46e5;
  --td-accent-soft: rgba(99, 102, 241, 0.1);
  --td-danger: #e11d48;
  --td-code-bg: #eef0f5;
  --td-shadow: 0 18px 50px rgba(15, 23, 42, 0.22);
  --td-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --td-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  all: initial;
}

@media (prefers-color-scheme: dark) {
  :host {
    --td-bg: #17181c;
    --td-bg-soft: #1f2127;
    --td-bg-hover: #2a2d36;
    --td-border: #2e313a;
    --td-text: #e5e7eb;
    --td-text-soft: #9ca3af;
    --td-text-faint: #6b7280;
    --td-accent: #818cf8;
    --td-accent-strong: #a5b4fc;
    --td-accent-soft: rgba(129, 140, 248, 0.16);
    --td-danger: #fb7185;
    --td-code-bg: #23252d;
    --td-shadow: 0 18px 50px rgba(0, 0, 0, 0.55);
  }
}

*, *::before, *::after { box-sizing: border-box; }

/* ---------------- 浮窗 ----------------
   交互拆成独立控件，语义不再混用：
   - 空闲：[已选 X 段 · Y 批注]（打开 / 收起面板） + [开始选择]
   - 选择中：[选择中 · 已选 X 段]（状态标签） + [✓ 完成] + [✕ 取消]
*/
.fab-wrap {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483646;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  font-family: var(--td-font);
  transition: opacity 0.16s ease, transform 0.16s ease;
}
/* 选择中改回横向一行：进度标签 + 完成 + 取消 */
.fab-wrap.is-selecting { flex-direction: row; align-items: center; }
.fab-wrap.is-hidden { opacity: 0; pointer-events: none; transform: translateY(10px); }
.fab-wrap .fab-start,
.fab-wrap .fab-progress,
.fab-wrap .fab-done,
.fab-wrap .fab-cancel { display: none; }
.fab-wrap:not(.is-selecting) .fab-start { display: inline-flex; }
.fab-wrap.is-selecting .fab-panel,
.fab-wrap.is-selecting .fab-start { display: none; }
.fab-wrap.is-selecting .fab-progress { display: inline-flex; }
.fab-wrap.is-selecting .fab-done,
.fab-wrap.is-selecting .fab-cancel { display: inline-flex; }

.fab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  padding: 0 16px 0 9px;
  border: 0;
  border-radius: 999px;
  background: linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%);
  color: #ffffff;
  font-family: var(--td-font);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(99, 102, 241, 0.4), 0 2px 6px rgba(15, 23, 42, 0.12);
  transition: transform 0.16s ease, box-shadow 0.16s ease, opacity 0.16s ease;
  user-select: none;
  -webkit-font-smoothing: antialiased;
}
.fab:hover { transform: translateY(-2px); box-shadow: 0 12px 28px rgba(99, 102, 241, 0.48), 0 2px 6px rgba(15, 23, 42, 0.14); }
.fab:active { transform: translateY(0); }
.fab.is-zero {
  background: linear-gradient(135deg, #64748b 0%, #475569 100%);
  box-shadow: 0 8px 24px rgba(71, 85, 105, 0.3), 0 2px 6px rgba(15, 23, 42, 0.12);
}
.fab-icon {
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.2);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fab-icon svg { width: 13px; height: 13px; display: block; }
.fab-text { white-space: nowrap; font-variant-numeric: tabular-nums; }

.fab-start,
.fab-progress,
.fab-done,
.fab-cancel {
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 40px;
  border-radius: 999px;
  font-family: var(--td-font);
  font-size: 13px;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  -webkit-font-smoothing: antialiased;
}
.fab-start,
.fab-done,
.fab-cancel { cursor: pointer; transition: transform 0.16s ease, box-shadow 0.16s ease, background-color 0.16s ease, color 0.16s ease, border-color 0.16s ease; }
.fab-start:hover,
.fab-done:hover,
.fab-cancel:hover { transform: translateY(-2px); }
.fab-start:active,
.fab-done:active,
.fab-cancel:active { transform: translateY(0); }
.fab-start svg,
.fab-done svg,
.fab-cancel svg { width: 14px; height: 14px; display: block; flex: none; }

.fab-start {
  padding: 0 16px 0 13px;
  border: 1px solid rgba(99, 102, 241, 0.5);
  background: var(--td-bg);
  color: var(--td-accent-strong);
  font-weight: 700;
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08);
}
.fab-start:hover:not(:disabled) { background: var(--td-accent-soft); box-shadow: 0 10px 26px rgba(99, 102, 241, 0.26); }
.fab-start:disabled { opacity: 0.5; cursor: not-allowed; transform: none; }

.fab-progress {
  padding: 0 16px;
  background: linear-gradient(135deg, #4f46e5 0%, #0ea5e9 100%);
  color: #ffffff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 8px 24px rgba(14, 165, 233, 0.36), 0 0 0 4px rgba(14, 165, 233, 0.16);
}

.fab-done {
  padding: 0 16px 0 13px;
  border: 0;
  background: linear-gradient(135deg, #10b981 0%, #059669 100%);
  color: #ffffff;
  font-weight: 700;
  box-shadow: 0 8px 22px rgba(16, 185, 129, 0.38), 0 2px 6px rgba(15, 23, 42, 0.1);
}
.fab-done:hover { box-shadow: 0 12px 26px rgba(16, 185, 129, 0.46); }

.fab-cancel {
  width: 40px;
  padding: 0;
  border: 1px solid var(--td-border);
  background: var(--td-bg);
  color: var(--td-text-soft);
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14);
}
.fab-cancel:hover { color: var(--td-danger); border-color: var(--td-danger); background: var(--td-bg); }

/* 选择模式提示条（抽屉关闭、仅显示浮窗时出现） */
.select-hint {
  position: fixed;
  left: 50%;
  bottom: 24px;
  z-index: 2147483645;
  transform: translate(-50%, 10px);
  max-width: 86vw;
  padding: 9px 16px;
  border-radius: 999px;
  background: rgba(17, 24, 39, 0.92);
  color: #ffffff;
  font-family: var(--td-font);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  box-shadow: 0 10px 28px rgba(15, 23, 42, 0.28);
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.18s ease, transform 0.18s ease, visibility 0.18s;
}
.select-hint.is-show { opacity: 1; visibility: visible; transform: translate(-50%, 0); }
.select-hint b { color: #7dd3fc; font-weight: 700; }

/* ---------------- 抽屉 ---------------- */
.drawer {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 2147483647;
  width: 400px;
  max-width: 94vw;
  height: 100vh;
  height: 100dvh;
  display: flex;
  flex-direction: column;
  background: var(--td-bg);
  color: var(--td-text);
  font-family: var(--td-font);
  font-size: 13px;
  line-height: 1.5;
  border-left: 1px solid var(--td-border);
  box-shadow: var(--td-shadow);
  transform: translateX(105%);
  visibility: hidden;
  transition: transform 0.26s cubic-bezier(0.22, 0.8, 0.3, 1), visibility 0.26s;
  text-align: left;
  letter-spacing: normal;
  -webkit-font-smoothing: antialiased;
}
.drawer.is-open { transform: translateX(0); visibility: visible; }

.head {
  flex: none;
  padding: 16px 16px 12px;
  border-bottom: 1px solid var(--td-border);
  background: var(--td-bg);
}
.head-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.brand-logo {
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 9px;
  background: linear-gradient(135deg, #6366f1, #8b5cf6);
  color: #ffffff;
  font-size: 15px;
  font-weight: 800;
  display: flex;
  align-items: center;
  justify-content: center;
  letter-spacing: 0.02em;
  box-shadow: 0 4px 10px rgba(99, 102, 241, 0.3);
}
.brand-text { min-width: 0; }
.brand-name { font-size: 14px; font-weight: 700; color: var(--td-text); line-height: 1.3; }
.conv-title {
  font-size: 12px;
  color: var(--td-text-soft);
  line-height: 1.4;
  margin-top: 1px;
  max-width: 240px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.head-actions { display: flex; align-items: center; gap: 4px; flex: none; }
.text-btn {
  border: 0;
  background: transparent;
  color: var(--td-text-soft);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.text-btn:hover:not(:disabled) { background: var(--td-bg-hover); color: var(--td-text); }
.text-btn.is-confirm { color: var(--td-danger); font-weight: 600; }
.text-btn:disabled { opacity: 0.4; cursor: default; }
.icon-btn {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--td-text-soft);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.icon-btn:hover { background: var(--td-bg-hover); color: var(--td-text); }
.icon-btn svg { width: 15px; height: 15px; display: block; }
.stats { display: flex; align-items: center; gap: 6px; margin-top: 10px; flex-wrap: wrap; }
.stat-pill {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.stat-selected { background: var(--td-accent-soft); color: var(--td-accent-strong); }
.stat-annot { background: rgba(245, 158, 11, 0.15); color: #b45309; }
.stat-total { font-size: 11px; color: var(--td-text-faint); margin-left: 2px; }

/* 选择模式开关（抽屉头部） */
.select-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 34px;
  margin-top: 10px;
  border-radius: 9px;
  border: 1px solid var(--td-accent);
  background: var(--td-accent);
  color: #ffffff;
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: 0.01em;
  cursor: pointer;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.select-toggle:hover { background: var(--td-accent-strong); border-color: var(--td-accent-strong); }
.select-toggle svg { width: 14px; height: 14px; display: block; }
.select-toggle.is-active {
  background: var(--td-accent-soft);
  border-color: var(--td-accent);
  color: var(--td-accent-strong);
}
.select-toggle.is-active:hover { background: rgba(225, 29, 72, 0.1); border-color: var(--td-danger); color: var(--td-danger); }

/* ---------------- 列表 ---------------- */
.list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overscroll-behavior: contain;
}
.list::-webkit-scrollbar { width: 8px; }
.list::-webkit-scrollbar-thumb { background: var(--td-border); border-radius: 4px; }
.empty { margin: auto; text-align: center; padding: 24px 12px; max-width: 260px; }
.empty-icon {
  width: 46px;
  height: 46px;
  margin: 0 auto 12px;
  border-radius: 13px;
  background: var(--td-bg-soft);
  border: 1px solid var(--td-border);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--td-text-faint);
}
.empty-icon svg { width: 22px; height: 22px; display: block; }
.empty-title { font-size: 13px; font-weight: 600; color: var(--td-text); margin-bottom: 4px; }
.empty-desc { font-size: 12px; line-height: 1.65; color: var(--td-text-soft); }
.diag-box {
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px dashed var(--td-border);
  border-radius: 9px;
  background: var(--td-bg-soft);
  text-align: left;
}
.diag-title { font-size: 12px; font-weight: 600; color: var(--td-text); margin-bottom: 3px; }
.diag-desc { font-size: 11px; line-height: 1.55; color: var(--td-text-soft); margin-bottom: 8px; }
.diag-btn {
  width: 100%;
  height: 28px;
  border-radius: 7px;
  border: 1px solid var(--td-border);
  background: var(--td-bg);
  color: var(--td-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.diag-btn:hover { border-color: var(--td-accent); color: var(--td-accent-strong); background: var(--td-accent-soft); }

.card {
  flex: none;
  border: 1px solid var(--td-border);
  border-radius: 10px;
  background: var(--td-bg-soft);
  padding: 10px 10px 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.card:hover { border-color: rgba(99, 102, 241, 0.45); box-shadow: 0 2px 10px rgba(99, 102, 241, 0.08); }
.card-top { display: flex; align-items: center; gap: 6px; }
.card-index {
  flex: none;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  color: var(--td-accent-strong);
  background: var(--td-accent-soft);
  padding: 3px 6px;
  border-radius: 5px;
  font-variant-numeric: tabular-nums;
}
.card-meta {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11px;
  color: var(--td-text-soft);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-remove {
  flex: none;
  border: 0;
  background: transparent;
  color: var(--td-text-faint);
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
  padding: 4px 6px;
  border-radius: 5px;
  cursor: pointer;
  transition: color 0.12s ease, background-color 0.12s ease;
}
.card-remove:hover { color: var(--td-danger); background: rgba(225, 29, 72, 0.09); }
.card-content {
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--td-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 148px;
  overflow-y: auto;
  padding-right: 2px;
}
.card-content::-webkit-scrollbar { width: 6px; }
.card-content::-webkit-scrollbar-thumb { background: var(--td-border); border-radius: 3px; }
.card-content.is-code {
  font-family: var(--td-mono);
  font-size: 11.5px;
  line-height: 1.55;
  background: var(--td-code-bg);
  border-radius: 6px;
  padding: 6px 8px;
}
.card-annotation {
  display: block;
  width: 100%;
  min-height: 30px;
  resize: vertical;
  border: 1px dashed var(--td-border);
  border-radius: 7px;
  background: var(--td-bg);
  color: var(--td-text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.5;
  padding: 5px 8px;
  outline: none;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.card-annotation::placeholder { color: var(--td-text-faint); opacity: 1; }
.card-annotation:focus {
  border-style: solid;
  border-color: var(--td-accent);
  box-shadow: 0 0 0 3px var(--td-accent-soft);
}

/* ---------------- 导出区 ---------------- */
.export {
  flex: none;
  border-top: 1px solid var(--td-border);
  padding: 10px 16px 14px;
  background: var(--td-bg);
}
.export-head {
  font-size: 11px;
  font-weight: 700;
  color: var(--td-text-soft);
  letter-spacing: 0.08em;
  margin-bottom: 6px;
}
/* 发送任务区：放在导出区最上方，强调“一键直达” */
.send-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  padding: 2px 0 8px;
  border-bottom: 1px dashed var(--td-border);
  margin-bottom: 2px;
}
.send-row .export-desc { flex: 1 1 100%; margin-top: 0; }
.send-row .btn { flex: 1 1 0; min-width: 96px; height: 30px; }
.btn-send { background: var(--td-accent); border-color: var(--td-accent); color: #ffffff; font-weight: 600; }
.btn-send:hover:not(:disabled) { background: var(--td-accent-strong); border-color: var(--td-accent-strong); color: #ffffff; }
.export-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-top: 1px dashed var(--td-border);
}
.export-row:first-of-type { border-top: 0; }
.export-info { min-width: 0; }
.export-name {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--td-text);
  line-height: 1.4;
}
.tag {
  font-size: 10px;
  font-weight: 700;
  line-height: 1.5;
  color: var(--td-accent-strong);
  background: var(--td-accent-soft);
  border-radius: 4px;
  padding: 0 5px;
  letter-spacing: 0.02em;
}
.export-desc { font-size: 11px; color: var(--td-text-soft); line-height: 1.45; margin-top: 1px; }
.export-btns { display: flex; gap: 5px; flex: none; }
.btn {
  height: 28px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid var(--td-border);
  background: var(--td-bg);
  color: var(--td-text);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.btn:hover:not(:disabled) { border-color: var(--td-accent); color: var(--td-accent-strong); background: var(--td-accent-soft); }
.btn-primary { background: var(--td-accent); border-color: var(--td-accent); color: #ffffff; }
.btn-primary:hover:not(:disabled) { background: var(--td-accent-strong); border-color: var(--td-accent-strong); color: #ffffff; }
.btn:disabled { opacity: 0.42; cursor: not-allowed; }

.toast {
  position: absolute;
  left: 50%;
  bottom: 210px;
  z-index: 5;
  max-width: 88%;
  padding: 7px 14px;
  border-radius: 999px;
  background: rgba(17, 24, 39, 0.92);
  color: #ffffff;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, 8px);
  transition: opacity 0.18s ease, transform 0.18s ease;
}
.toast.is-show { opacity: 1; transform: translate(-50%, 0); }

.fab:focus-visible,
.fab-start:focus-visible,
.fab-done:focus-visible,
.fab-cancel:focus-visible,
.select-toggle:focus-visible,
.text-btn:focus-visible,
.icon-btn:focus-visible,
.btn:focus-visible,
.card-remove:focus-visible {
  outline: 2px solid var(--td-accent);
  outline-offset: 2px;
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 纯 DOM 构造工具：抽屉模板不使用 innerHTML / 字符串 HTML。
 * ChatGPT 等开启 Trusted Types（require-trusted-types-for 'script'）的页面会拒绝字符串 HTML 赋值，
 * 用 createElement / createElementNS 构造 UI 可在任意严格 CSP 页面稳定运行。
 */
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: Array<Node | string | null | undefined>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') el.className = value;
    else el.setAttribute(key, value);
  }
  for (const child of children) {
    if (child === null || child === undefined) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

function svg(tag: string, attrs: Record<string, string> = {}, ...children: Array<SVGElement | string>): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  for (const child of children) el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  return el;
}

const ICON_ATTRS: Record<string, string> = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
  'aria-hidden': 'true',
};

function checkIcon(): SVGElement {
  return svg('svg', { ...ICON_ATTRS, 'stroke-width': '3' }, svg('path', { d: 'M20 6 9 17l-5-5' }));
}

function selectIcon(): SVGElement {
  return svg(
    'svg',
    { ...ICON_ATTRS, 'stroke-width': '2.2' },
    svg('rect', { x: '3', y: '3', width: '18', height: '18', rx: '4' }),
    svg('path', { d: 'm8 12 3 3 5-6' }),
  );
}

function closeIcon(): SVGElement {
  return svg('svg', { ...ICON_ATTRS, 'stroke-width': '2.4' }, svg('path', { d: 'M6 6l12 12M18 6 6 18' }));
}

function emptyIcon(): SVGElement {
  return svg(
    'svg',
    { ...ICON_ATTRS, 'stroke-width': '1.8' },
    svg('rect', { x: '4', y: '3', width: '16', height: '18', rx: '3' }),
    svg('path', { d: 'M8 8h8M8 12h8M8 16h5' }),
  );
}

const HOST_ID = 'thought-distill-root';

/**
 * 悬浮球 + 预览抽屉。整个 UI 封装在 Shadow DOM 中，与宿主页面的 Tailwind / Angular Material 样式彻底隔离。
 * 交互回调全部交给 SelectionEngine 处理，这里只负责展示与事件转发。
 */
export class FloatingDrawer {
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;

  private readonly fabWrap: HTMLElement;
  private readonly fabPanel: HTMLButtonElement;
  private readonly fabStart: HTMLButtonElement;
  private readonly fabProgressText: HTMLElement;
  private readonly fabDone: HTMLButtonElement;
  private readonly fabCancel: HTMLButtonElement;
  private readonly fabText: HTMLElement;
  private readonly drawer: HTMLElement;
  private readonly convTitle: HTMLElement;
  private readonly selectedStat: HTMLElement;
  private readonly annotStat: HTMLElement;
  private readonly totalStat: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;
  private readonly selectToggle: HTMLButtonElement;
  private readonly selectToggleText: HTMLElement;
  private readonly selectHint: HTMLElement;
  private readonly exportButtons: HTMLButtonElement[];
  private readonly sendButtons: HTMLButtonElement[];
  private readonly toastEl: HTMLElement;

  private view: DrawerView | null = null;
  private isOpen = false;
  private clearConfirm = false;
  private clearTimer: number | null = null;
  private toastTimer: number | null = null;
  private readonly annotationTimers = new Map<string, number>();

  constructor(private readonly callbacks: DrawerCallbacks) {
    this.host = document.createElement('div');
    this.host.id = HOST_ID;
    this.host.dataset.tdUi = 'true';
    this.shadow = this.host.attachShadow({ mode: 'open' });
    // 用 DOM API 挂载模板（不使用 shadow.innerHTML，兼容 Trusted Types 页面）
    this.shadow.replaceChildren(this.buildTemplate());

    this.fabWrap = this.query<HTMLElement>('.fab-wrap');
    this.fabPanel = this.query<HTMLButtonElement>('.fab-panel');
    this.fabStart = this.query<HTMLButtonElement>('.fab-start');
    this.fabProgressText = this.query<HTMLElement>('.fab-progress-text');
    this.fabDone = this.query<HTMLButtonElement>('.fab-done');
    this.fabCancel = this.query<HTMLButtonElement>('.fab-cancel');
    this.fabText = this.query<HTMLElement>('.fab-text');
    this.drawer = this.query<HTMLElement>('.drawer');
    this.convTitle = this.query<HTMLElement>('.conv-title');
    this.selectedStat = this.query<HTMLElement>('.stat-selected');
    this.annotStat = this.query<HTMLElement>('.stat-annot');
    this.totalStat = this.query<HTMLElement>('.stat-total');
    this.listEl = this.query<HTMLElement>('.list');
    this.clearBtn = this.query<HTMLButtonElement>('.clear-btn');
    this.closeBtn = this.query<HTMLButtonElement>('.close-btn');
    this.selectToggle = this.query<HTMLButtonElement>('.select-toggle');
    this.selectToggleText = this.query<HTMLElement>('.select-toggle-text');
    this.selectHint = this.query<HTMLElement>('.select-hint');
    this.toastEl = this.query<HTMLElement>('.toast');
    this.exportButtons = Array.from(this.shadow.querySelectorAll<HTMLButtonElement>('.export-btns .btn'));
    this.sendButtons = Array.from(this.shadow.querySelectorAll<HTMLButtonElement>('.send-row .btn'));

    this.bindEvents();
    document.documentElement.appendChild(this.host);
  }

  // ================================================================ 对外 API
  setState(view: DrawerView, options: DrawerStateOptions = {}): void {
    this.view = view;
    const count = view.items.length;

    const hasBlocks = view.totalBlocks > 0;
    // 空闲态：统计胶囊显示「已选 X 段 · Y 批注」，点击打开 / 收起面板
    this.fabText.textContent = `已选 ${count} 段 · ${view.annotationCount} 批注`;
    this.fabPanel.classList.toggle('is-zero', count === 0);
    this.fabPanel.title = '打开 / 收起已选片段面板';
    this.fabPanel.setAttribute('aria-label', `打开已选片段面板（已选 ${count} 段）`);
    // 选择中：状态标签显示「选择中 · 已选 X 段」，完成 / 取消为两个独立按钮
    this.fabProgressText.textContent = `选择中 · 已选 ${count} 段`;
    this.fabWrap.classList.toggle('is-selecting', view.selecting);
    this.fabStart.disabled = !hasBlocks;
    this.fabStart.title = hasBlocks
      ? '进入选择模式：点击选整段，拖动选中文字只选那一部分'
      : '当前页面未识别到可选取的对话内容，可打开面板查看诊断';
    this.selectedStat.textContent = `已选 ${count} 段`;
    this.annotStat.textContent = `${view.annotationCount} 条批注`;
    this.totalStat.textContent = hasBlocks ? `当前对话共 ${view.totalBlocks} 个可选片段` : '';
    this.convTitle.textContent = `${view.platformLabel} · ${view.conversationTitle}`;
    this.convTitle.title = this.convTitle.textContent;

    this.selectToggle.classList.toggle('is-active', view.selecting);
    this.selectToggle.setAttribute('aria-pressed', view.selecting ? 'true' : 'false');
    this.selectToggleText.textContent = view.selecting ? '完成选择' : '开始选择段落';
    this.selectToggle.disabled = !view.selecting && !hasBlocks;
    this.updateSelectHint();

    this.clearBtn.disabled = count === 0;
    this.exportButtons.forEach((button) => {
      button.disabled = count === 0;
    });
    this.sendButtons.forEach((button) => {
      button.disabled = count === 0;
    });

    if (!options.skipList) {
      this.resetClearButton();
      this.renderList();
    }
  }

  private updateSelectHint(): void {
    const show = Boolean(this.view?.selecting) && !this.isOpen;
    this.selectHint.classList.toggle('is-show', show);
  }

  /** 内联批注框输入时，把内容同步到抽屉中对应卡片（不重建列表） */
  syncAnnotation(id: string, text: string): void {
    const textarea = this.listEl.querySelector<HTMLTextAreaElement>(`textarea.card-annotation[data-id="${id}"]`);
    if (!textarea || textarea.value === text) return;
    textarea.value = text;
    this.autosize(textarea);
  }

  toast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.add('is-show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    const duration = message.length > 18 ? 3600 : 1900;
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null;
      this.toastEl.classList.remove('is-show');
    }, duration);
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.drawer.classList.add('is-open');
    this.fabWrap.classList.add('is-hidden');
    this.fabPanel.setAttribute('aria-expanded', 'true');
    this.updateSelectHint();
    // 等本次点击事件结束后再监听外部点击，避免刚打开就被关闭
    window.setTimeout(() => {
      if (this.isOpen) document.addEventListener('pointerdown', this.handleOutsidePointerDown, true);
    }, 0);
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.drawer.classList.remove('is-open');
    this.fabWrap.classList.remove('is-hidden');
    this.fabPanel.setAttribute('aria-expanded', 'false');
    this.updateSelectHint();
    document.removeEventListener('pointerdown', this.handleOutsidePointerDown, true);
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  // ================================================================ 渲染
  private renderList(): void {
    const items = this.view?.items ?? [];
    const scrollTop = this.listEl.scrollTop;
    this.listEl.textContent = '';

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      const icon = document.createElement('div');
      icon.className = 'empty-icon';
      icon.appendChild(emptyIcon());
      const title = document.createElement('div');
      title.className = 'empty-title';
      title.textContent = '还没有勾选任何段落';
      const desc = document.createElement('div');
      desc.className = 'empty-desc';
      desc.textContent =
        '点击右下角「开始选择」进入选择模式：点击段落选整段，按住拖动选中文字则只选那一部分；勾选后可添加批注，再一键导出或发送到 WorkBuddy / DSH。';
      empty.append(icon, title, desc);

      // 当前页面一个内容块都没识别到时，给出排查入口（复制诊断信息）
      if (this.view && this.view.totalBlocks === 0) {
        const box = document.createElement('div');
        box.className = 'diag-box';
        const diagTitle = document.createElement('div');
        diagTitle.className = 'diag-title';
        diagTitle.textContent = '未识别到当前页面的对话内容';
        const diagDesc = document.createElement('div');
        diagDesc.className = 'diag-desc';
        diagDesc.textContent = '请确认已打开具体对话且正文已加载完成；若仍为空，可复制诊断信息用于排查页面结构变化。';
        const diagBtn = document.createElement('button');
        diagBtn.type = 'button';
        diagBtn.className = 'diag-btn';
        diagBtn.textContent = '复制诊断信息';
        diagBtn.addEventListener('click', () => this.callbacks.onCopyDiagnostics());
        box.append(diagTitle, diagDesc, diagBtn);
        empty.appendChild(box);
      }

      this.listEl.appendChild(empty);
      return;
    }

    items.forEach((item, index) => {
      this.listEl.appendChild(this.buildCard(item, index));
    });
    this.listEl.scrollTop = scrollTop;
  }

  private buildCard(item: SelectedItem, index: number): HTMLElement {
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'listitem');
    card.dataset.id = item.id;

    const top = document.createElement('div');
    top.className = 'card-top';

    const indexEl = document.createElement('span');
    indexEl.className = 'card-index';
    indexEl.textContent = `片段 ${index + 1}`;

    const meta = document.createElement('span');
    meta.className = 'card-meta';
    const isRange = typeof item.range_start === 'number' && typeof item.range_end === 'number';
    meta.textContent = `第 ${item.turn_index} 轮 · ${ROLE_LABELS[item.role] ?? item.role} · ${TYPE_LABELS[item.type] ?? item.type}${isRange ? ' · 摘录' : ''}`;

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'card-remove';
    remove.textContent = '移除';
    remove.title = '从已选片段中移除';
    remove.addEventListener('click', () => this.callbacks.onRemove(item.id));

    top.append(indexEl, meta, remove);

    const content = document.createElement('div');
    content.className = item.type === 'code' ? 'card-content is-code' : 'card-content';
    content.textContent = item.content_md;

    const textarea = document.createElement('textarea');
    textarea.className = 'card-annotation';
    textarea.dataset.id = item.id;
    textarea.rows = 1;
    textarea.placeholder = '添加批注 / 给 Agent 的整理指令…';
    textarea.value = item.annotation;
    textarea.addEventListener('input', () => {
      this.autosize(textarea);
      this.scheduleAnnotation(item.id, textarea.value);
    });
    textarea.addEventListener('blur', () => {
      this.flushAnnotation(item.id, textarea.value);
    });

    card.append(top, content, textarea);
    // 等节点挂载后再计算高度
    window.requestAnimationFrame(() => this.autosize(textarea));
    return card;
  }

  private autosize(textarea: HTMLTextAreaElement): void {
    textarea.style.height = 'auto';
    const next = Math.min(Math.max(textarea.scrollHeight + 2, 30), 132);
    textarea.style.height = `${next}px`;
  }

  private scheduleAnnotation(id: string, value: string): void {
    const existing = this.annotationTimers.get(id);
    if (existing !== undefined) window.clearTimeout(existing);
    const timer = window.setTimeout(() => {
      this.annotationTimers.delete(id);
      this.callbacks.onAnnotationChange(id, value);
    }, 250);
    this.annotationTimers.set(id, timer);
  }

  private flushAnnotation(id: string, value: string): void {
    const existing = this.annotationTimers.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      this.annotationTimers.delete(id);
    }
    this.callbacks.onAnnotationChange(id, value);
  }

  // ================================================================ 事件
  private bindEvents(): void {
    // 浮窗：统计胶囊只负责开合面板；开始 / 完成 / 取消各自独立
    this.fabPanel.addEventListener('click', () => this.toggle());
    this.fabStart.addEventListener('click', () => this.callbacks.onStartSelecting());
    this.fabDone.addEventListener('click', () => this.callbacks.onFinishSelecting());
    this.fabCancel.addEventListener('click', () => this.callbacks.onCancelSelecting());
    this.closeBtn.addEventListener('click', () => this.close());
    this.clearBtn.addEventListener('click', () => this.handleClearClick());
    this.selectToggle.addEventListener('click', () => this.callbacks.onToggleSelecting());

    this.sendButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const target = button.dataset.target as TaskTarget | undefined;
        if (target === 'workbuddy' || target === 'dsh') this.callbacks.onSendTask(target);
      });
    });

    this.exportButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const mode = button.dataset.mode as ExportMode | undefined;
        const action = button.dataset.action;
        if (!mode || !action) return;
        if (action === 'copy') this.callbacks.onCopy(mode);
        else if (action === 'download') this.callbacks.onDownload(mode);
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && this.isOpen) this.close();
    });
  }

  private handleClearClick(): void {
    if (!this.view || this.view.items.length === 0) return;
    if (!this.clearConfirm) {
      this.clearConfirm = true;
      this.clearBtn.textContent = '再点一次清空';
      this.clearBtn.classList.add('is-confirm');
      if (this.clearTimer !== null) window.clearTimeout(this.clearTimer);
      this.clearTimer = window.setTimeout(() => this.resetClearButton(), 2600);
      return;
    }
    this.resetClearButton();
    this.callbacks.onClear();
  }

  private resetClearButton(): void {
    this.clearConfirm = false;
    if (this.clearTimer !== null) {
      window.clearTimeout(this.clearTimer);
      this.clearTimer = null;
    }
    this.clearBtn.textContent = '清空';
    this.clearBtn.classList.remove('is-confirm');
  }

  private readonly handleOutsidePointerDown = (event: Event): void => {
    if (!this.isOpen) return;
    const path = event.composedPath();
    if (path.includes(this.host)) return;
    // 选择模式下点击正文段落 / 批注框属于“选取”操作，不应关闭抽屉
    if (this.view?.selecting) {
      const inContent = path.some(
        (node) =>
          node instanceof Element &&
          (node.classList.contains('td-block') ||
            node.classList.contains('td-annotation-box') ||
            node.classList.contains('td-overlay')),
      );
      if (inContent) return;
    }
    this.close();
  };

  private query<T extends Element>(selector: string): T {
    const el = this.shadow.querySelector<T>(selector);
    if (!el) throw new Error(`[采思] 抽屉模板缺少元素：${selector}`);
    return el;
  }

  /** 纯 DOM 构造抽屉与浮窗模板（不使用 innerHTML，兼容 Trusted Types 页面） */
  private buildTemplate(): DocumentFragment {
    const frag = document.createDocumentFragment();
    const style = document.createElement('style');
    style.textContent = DRAWER_CSS;
    frag.appendChild(style);

    // ---------------- 浮窗：空闲态 [统计胶囊][开始选择]；选择中 [进度标签][完成][取消] ----------------
    const fabPanel = h(
      'button',
      {
        class: 'fab fab-panel',
        type: 'button',
        part: 'fab',
        'aria-label': '打开已选片段面板',
        'aria-expanded': 'false',
        'aria-controls': 'td-drawer',
      },
      h('span', { class: 'fab-icon', 'aria-hidden': 'true' }, checkIcon()),
      h('span', { class: 'fab-text' }, '已选 0 段 · 0 批注'),
    );
    const fabStart = h(
      'button',
      { class: 'fab-start', type: 'button', title: '进入选择模式：点击选整段，拖动选中文字只选那一部分' },
      selectIcon(),
      h('span', {}, '开始选择'),
    );
    const fabProgress = h(
      'span',
      { class: 'fab-progress', role: 'status' },
      h('span', { class: 'fab-progress-text' }, '选择中 · 已选 0 段'),
    );
    const fabDone = h(
      'button',
      { class: 'fab-done', type: 'button', title: '完成选择并打开面板查看 / 导出' },
      checkIcon(),
      h('span', {}, '完成'),
    );
    const fabCancel = h(
      'button',
      { class: 'fab-cancel', type: 'button', title: '取消选择（Esc）', 'aria-label': '取消选择' },
      closeIcon(),
    );
    // DOM 顺序与空闲态纵向视觉一致：开始选择在上，已选统计胶囊在下（右对齐），减少对正文的横向遮挡
    const fabWrap = h('div', { class: 'fab-wrap', part: 'fab' }, fabStart, fabPanel, fabProgress, fabDone, fabCancel);
    frag.appendChild(fabWrap);

    // ---------------- 抽屉 ----------------
    const head = h(
      'header',
      { class: 'head' },
      h(
        'div',
        { class: 'head-row' },
        h(
          'div',
          { class: 'brand' },
          h('span', { class: 'brand-logo', 'aria-hidden': 'true' }, '萃'),
          h(
            'div',
            { class: 'brand-text' },
            h('div', { class: 'brand-name' }, '采思'),
            h('div', { class: 'conv-title' }, '等待对话…'),
          ),
        ),
        h(
          'div',
          { class: 'head-actions' },
          h('button', { class: 'text-btn clear-btn', type: 'button', title: '清空当前会话的全部已选片段' }, '清空'),
          h('button', { class: 'icon-btn close-btn', type: 'button', 'aria-label': '关闭抽屉', title: '关闭' }, closeIcon()),
        ),
      ),
      h(
        'div',
        { class: 'stats' },
        h('span', { class: 'stat-pill stat-selected' }, '已选 0 段'),
        h('span', { class: 'stat-pill stat-annot' }, '0 条批注'),
        h('span', { class: 'stat-total' }),
      ),
      h(
        'button',
        {
          class: 'select-toggle',
          type: 'button',
          'aria-pressed': 'false',
          title: '进入选择模式后，点击选整段，拖动选中文字只选那一部分',
        },
        selectIcon(),
        h('span', { class: 'select-toggle-text' }, '开始选择段落'),
      ),
    );

    const listEl = h('div', { class: 'list', role: 'list', 'aria-label': '已选片段列表' });

    const exportRow = (
      name: string,
      tag: string,
      desc: string,
      mode: ExportMode,
      downloadLabel: string,
    ): HTMLElement =>
      h(
        'div',
        { class: 'export-row' },
        h(
          'div',
          { class: 'export-info' },
          h('div', { class: 'export-name' }, name, ' ', h('span', { class: 'tag' }, tag)),
          h('div', { class: 'export-desc' }, desc),
        ),
        h(
          'div',
          { class: 'export-btns' },
          h('button', { class: 'btn', type: 'button', 'data-action': 'copy', 'data-mode': mode }, '复制'),
          h('button', { class: 'btn btn-primary', type: 'button', 'data-action': 'download', 'data-mode': mode }, downloadLabel),
        ),
      );

    const footer = h(
      'footer',
      { class: 'export' },
      h('div', { class: 'export-head' }, '发送任务'),
      h(
        'div',
        { class: 'send-row' },
        h(
          'button',
          {
            class: 'btn btn-send',
            type: 'button',
            'data-target': 'workbuddy',
            title: '用 Agent 任务包打开 WorkBuddy（默认模型），确认后回车执行',
          },
          '发送到 WorkBuddy',
        ),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            'data-target': 'dsh',
            title: '复制 Agent 任务包并唤起 DSH（DSH 桌面端不支持深链携带内容，需在输入框粘贴后回车执行）',
          },
          '发送到 DSH',
        ),
        h(
          'div',
          { class: 'export-desc' },
          'WorkBuddy：深链预填任务输入框，默认模型直接执行；DSH：自动复制任务包并唤起窗口，Ctrl+V 后回车执行',
        ),
      ),
      h('div', { class: 'export-head', style: 'margin-top:8px' }, '导出'),
      exportRow('纯净笔记', 'Clean MD', '仅所选片段，批注以引用块附在对应段落下方', 'clean', '下载 .md'),
      exportRow('Agent 任务包', 'Agent Pack', '顶部注入「严格保真 / 禁止扩写」约束 + 片段与批注', 'agent-pack', '下载 .md'),
      exportRow('结构化 JSON', 'JSON', '标准 Schema，供本地脚本 / Agent 直接消费', 'json', '下载 .json'),
    );

    const toast = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    const drawer = h(
      'aside',
      { class: 'drawer', id: 'td-drawer', role: 'dialog', 'aria-label': '采思已选片段' },
      head,
      listEl,
      footer,
      toast,
    );
    frag.appendChild(drawer);

    const hint = h(
      'div',
      { class: 'select-hint', role: 'status', 'aria-live': 'polite' },
      h('b', {}, '选择模式'),
      ' · 点击选整段，拖动选中文字只选那一部分 · 点右下角「完成」查看并导出，Esc 取消',
    );
    frag.appendChild(hint);

    return frag;
  }
}
