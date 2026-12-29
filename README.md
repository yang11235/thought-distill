# 采思（ThoughtDistill）

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![CI](https://github.com/yang11235/thought-distill/actions/workflows/ci.yml/badge.svg)](https://github.com/yang11235/thought-distill/actions/workflows/ci.yml)
[![Chrome](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4.svg)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)

> 采撷所思，提炼成章 —— 阅读即筛选（In-situ Curation）+ 严格保真导出（Strict Fidelity Export）

中文名 **采思**（ThoughtDistill），Chrome 浏览器插件（Manifest V3，**100% 本地运行、无后端、无账号、零外部网络请求**）。在 ChatGPT / Gemini 的多轮对话里按**段落 / 句子**精细勾选干货、给片段写**批注**，再一键导出成干净的 Markdown 笔记、带“禁止扩写”硬约束的 **Agent 任务包**或标准 JSON，也可以**直接把任务发送到 WorkBuddy / DSH**。

![真实 Chrome 中的悬浮抽屉](docs/e2e-drawer.png)

## 功能一览（P0 / MVP）

- **点击浮窗才启用的选择模式（浮窗按钮语义拆分）**：默认页面没有任何常驻勾选框，保持干净。右下角浮窗分两种状态、四个职责单一的按钮：
  - 空闲态：`[已选 X 段 · Y 批注]` 统计胶囊（点击直接开合预览抽屉，不改变选择模式）+ `[开始选择]`；
  - 选择中：`[选择中 · 已选 X 段]` 进度标签 + `[完成]`（退出选择并打开抽屉）+ `[取消]`（仅退出、不打开抽屉，`Esc` 同效）。
  进入选择模式后，内容右侧留白区才显示大尺寸勾选控件（22×22 横向一行）；**选择模式下直接点击段落本体即可选中 / 取消**，点击段落里某一句（`<br>` 分行）或某个要点也只选中那一句；悬停有虚线预览框。
- **精细化到「点」**：一段话里用 `<br>` 换行分出的多个要点、多个 `div` 组成的要点、松散列表项（`<li><p>要点一<br>补充</p></li>`）、嵌套列表（父要点 + 子列表）都会拆成可单独勾选的块；未选中的行不会进入导出，行块导出时保留加粗 / 列表前缀等格式。
- **表格 / 代码块 / 任意元素均可框选**：高亮框、勾选控件与「全选本条」统一渲染在独立覆盖层 `.td-overlay` 中（`position: fixed`、挂在 `<html>` 下、按 `getBoundingClientRect` 的视口坐标定位），不再往 `<table>` 等元素内部塞节点（彻底修复表格无法框选）。
- **高亮严格跟随滚动**：ChatGPT / Gemini 的滚动发生在 `overflow:auto` 的内部容器里（`window.scrollY` 恒为 0），覆盖层改用视口坐标系并监听捕获阶段 `scroll`（`requestAnimationFrame` 节流）重新布局；同时沿祖先链求交裁剪容器（`clipRectFor`），高亮 / 控件滚出可视区或滚动容器时自动隐藏、滚回即恢复，不会悬浮在侧栏或顶栏上。
- **同时兼容 ChatGPT 新旧两套 DOM 布局（修复 2026 新布局“没有任何可选内容”）**：ChatGPT 2026 年灰度推送的 Chat / Work 新布局移除了 `data-message-author-role` 与 `conversation-turn-*`，旧适配器命中数全部为 0。现已同时支持：
  - **旧布局**：`article[data-testid="conversation-turn-N"]` + `[data-message-author-role]` + `.markdown`；
  - **新布局**：消息单元 `[data-content-search-unit-key="fallback-turn-N:M:user|assistant"]`（同一元素带 `data-chatgpt-search-unit-key`）、轮次包裹 `[data-turn-key]`、角色标签 `h4[data-conversation-role]`、用户气泡 `[data-user-message-bubble]`、助手正文 `[data-markdown-text-style="assistant-message"]`、语义块 `[data-d-block]` / `data-d-component="text|title|math|code"`；标题块输出为 `###`，代码块为 **CodeMirror 6**（`.cm-editor > .cm-content[data-language] > .cm-line`，没有 `<pre>`，导出时压平为带语言标识的围栏代码），公式支持 `.katex` 与新版 `[data-math-source]`（含 `data-math-display`），表格 / 引用 / 列表照常识别；切换会话瞬间同时存在的隐藏旧 `.thread-scroll-container` 会被自动排除。
- **Trusted Types 兼容**：ChatGPT 的 CSP `require-trusted-types-for 'script'` 会拒绝任何字符串 `innerHTML` 赋值；扩展内全部 UI（覆盖层、铅笔图标、抽屉 Shadow DOM 模板、空状态图标）改为纯 DOM API 构造（`createElement` / `createElementNS` / `DocumentFragment`），覆盖层每次用 `replaceChildren(frag)` 原子替换。当页面确实识别不到任何内容块时，抽屉空状态会出现「复制诊断信息」按钮，一键把适配器命中计数复制到剪贴板；每次扫描的摘要（布局类型 / 命中计数 / 轮次与块数量，不含正文）也会写入 `chrome.storage.local` 的 `td:diag:last`，便于真实环境排查。
- **相邻句子控件不重叠**：勾选控件改为横向一行（高 22px）并按行 / 块顶部定位，批注框按打开顺序插在对应段落下方；控件之间、控件与批注框之间、多个批注框之间都不会重叠；窄视口下自动收进内容内侧并通过占位检测依次错开。
- **气泡级兜底**：每轮对话提供「全选本条 / 取消本条」，并实时显示 `已选/总数`。
- **批注即 Prompt**：勾选后出现铅笔按钮，点击在段落下方展开极简输入框；纯文本、自动保存。批注既是人类备忘，也是下游 Agent 的整理指令（如 `作为总论点`、`与第 5 轮合并`、`删掉第一句只留结论`）。
- **悬浮球 + 预览抽屉**：右下角浮窗实时显示 `已选 X 段 · Y 批注`（选择中切换为 `选择中 · 已选 X 段` + 完成 / 取消）；点击统计胶囊或「完成」展开 Shadow DOM 抽屉，按对话顺序预览所有片段，可移除、直接编辑批注、二次确认清空。
- **直接发送任务到 WorkBuddy / DSH**：
  - **WorkBuddy**：抽屉「发送任务」区一键唤起 `workbuddy-ai://task?action=start&prompt=…`（兼容旧版回退 `workbuddy://`），把 Agent 任务包预填到新任务输入框，**不传 `model` 参数即使用当前默认模型**；超过 8000 字时自动截断 prompt 并把完整任务包复制到剪贴板提示；
  - **DSH（DeepSeek Harness）**：桌面端仅注册 `dsh://open`（只聚焦窗口、不支持携带任务），且其本地 RPC 网关（`dsh-api-gateway`）为带鉴权的 WebSocket，浏览器扩展无法直接提交任务。因此改为**先在页面仍有焦点、且处于点击手势的同步调用栈内写入剪贴板**（隐藏 textarea + `execCommand('copy')`，不依赖异步 Clipboard API 的焦点检查），**再唤起** `dsh://open`——顺序反过来会因 DSH 抢占窗口焦点导致 `Document is not focused`，剪贴板写不进去。同步写入被拦截时才退回异步 Clipboard API（仍在唤起前完成）。toast 会明确报出复制字数并提示：`已复制任务包（N 字）并唤起 DSH：在输入框 Ctrl+V 后回车执行` / 唤起被拦截时 `未能唤起 DSH：任务包（N 字）已复制，请手动切换到 DSH 粘贴执行` / 剪贴板被拒时 `DSH 已唤起，但浏览器拒绝了剪贴板写入：请回到抽屉点「复制 Agent Pack」后粘贴执行`。
- **三种导出**：
  - **模式 A · 纯净笔记（Clean MD）**：仅所选片段，批注以 `> **批注**：…` 附在对应段落下方；
  - **模式 B · Agent 任务包（Agent Pack）**：顶部注入 PRD §3 的「严格保真 / 禁止扩写」约束模板 + 片段与批注；
  - **模式 C · 结构化 JSON**：标准 Schema（`meta` + `items`），供本地脚本 / Agent 直接消费。
- **噪点清洗**：自动剔除「Copy code」按钮、回复操作图标、无障碍隐藏文本、公式渲染冗余层等；代码块保留语言标识，表格转 GFM 表格，KaTeX / MathJax 公式还原为 `$…$` / `$$…$$`。
- **本地持久化**：`chrome.storage.local`，Key 为 `td:{platform}:{conversationId}`；刷新后自动恢复勾选与批注；SPA 切换会话严格隔离；新对话从 `pending` 拿到真实 ID 后自动迁移。

![真实 Chrome 中的页面勾选效果](docs/e2e-chatgpt.png)

## 安装（加载已解压扩展）

```bash
git clone https://github.com/yang11235/thought-distill.git
cd thought-distill
npm install
npm run build      # 类型检查 + 构建，产出 dist/
npm run package    # 可选：打包为 release/thought-distill-0.4.2.zip
```

1. 打开 Chrome：`chrome://extensions` → 右上角开启「开发者模式」；
2. 点击「加载已解压的扩展程序」，选择本项目的 **`dist/`** 目录（或到 [Releases](https://github.com/yang11235/thought-distill/releases) 下载 zip 解压后的目录，zip 根目录即 `manifest.json`）；
3. 打开 `https://chatgpt.com` 或 `https://gemini.google.com` 的任意多轮对话即可看到右下角浮窗 `已选 0 段 · 0 批注` 与 `开始选择`：
   - 点击 `开始选择` 进入选择模式，页面出现大尺寸勾选控件与底部提示条；
   - 直接点击段落 / 某一句 / 表格即可选中；点浮窗 `完成` 退出并打开抽屉，点 `取消` 或按 `Esc` 仅退出。

> 修改代码后：`npm run build`，再到 `chrome://extensions` 点击扩展卡片上的刷新按钮，并刷新对话页。

## 使用说明

| 操作 | 位置 | 说明 |
| --- | --- | --- |
| 开合预览抽屉（空闲） | 浮窗「开始选择」下方的统计胶囊 `已选 X 段 · Y 批注` | 只开合面板，不改变选择模式 |
| 开始选择 | 浮窗 `开始选择`（或抽屉头部「开始选择段落」） | 默认无任何常驻控件；开启后才显示勾选框与「全选本条」 |
| 选中 / 取消某一段或某一句 | 选择模式下直接点击段落本体，或点击右侧大复选框 | 一段话用换行分的多个要点可逐句勾选；表格可直接点击 |
| 添加 / 编辑批注 | 勾选后右侧铅笔按钮 / 抽屉卡片输入框 | 两处实时双向同步，自动保存；相邻句子的批注框按顺序排列不重叠 |
| 全选 / 取消本条 | 轮次右侧「全选本条 / 取消本条」 | 含 `已选/总数` 计数 |
| 完成 / 取消选择 | 选择中浮窗 `完成` / `取消`（`Esc` 同取消） | `完成` = 退出并打开抽屉；`取消` = 只退出，已选片段保留 |
| 预览、移除、清空 | 抽屉 | 清空需二次确认 |
| 发送任务 | 抽屉底部「发送任务」区 | WorkBuddy：深链预填任务，默认模型，确认后回车执行；DSH：唤起窗口 + 复制任务包，在 DSH 输入框 `Ctrl+V` 后回车执行 |
| 复制 / 下载 | 抽屉底部「导出」区 | Clean MD / Agent Pack / JSON 各自支持复制与下载 |

### 导出示例

**Agent Pack**（顶部约束固定为 PRD §3 模板）：

````markdown
你是一位严谨的笔记整理助手。请基于下方用户从多轮对话中筛选出的“已选片段”及“批注”，整理成……

【严格约束 - 违背即失败】
1. 忠实原文：……
…
5. 输出格式：纯 Markdown 笔记，层级克制，适合直接存入本地知识库。

---
来源平台：ChatGPT
对话标题：ThoughtDistill 设计讨论
对话链接：https://chatgpt.com/c/xxxx

### 片段 1（第 2 轮 · assistant · code）
```json
{
  "source": "chatgpt",
  "fidelity_mode": "strict_extract"
}
```

> **批注/指令**：保留完整 JSON，不要改写字段与缩进
````

**Clean MD**：`# 对话标题` + 各片段正文（批注为 `> **批注**：…`）。

**JSON**：`meta` 字段为 `source / url / conversation_id / title / exported_at / fidelity_mode`，`items[]` 字段为 `id / turn_index / role / type / content_md / annotation / selected_at`。

## 目录结构

```text
thought-distill/
├── public/
│   ├── manifest.json            # MV3，权限仅 storage
│   └── icons/                   # 由 scripts/gen-icons.mjs 生成的 PNG 图标
├── scripts/
│   ├── gen-icons.mjs            # 纯 Node 生成图标（无图形库依赖）
│   ├── package.mjs              # 纯 Node 打包 dist → release/*.zip（npm run package）
│   ├── fixtures.ts              # ChatGPT / Gemini 对话页夹具（含细化选择夹具，冒烟测试与 E2E 共用）
│   ├── smoke-test.ts            # jsdom 冒烟测试（npm test，16 组断言）
│   ├── e2e/
│   │   ├── run-e2e.ts           # 真实 Chrome 端到端测试（npm run e2e，142 项断言）
│   │   └── certs/               # 仅用于本地 HTTPS 夹具服务器的自签证书
│   └── preview/                 # 本地视觉自测页（npm run preview:ui）
├── src/
│   ├── types.ts                 # 全局数据结构与 Adapter 接口
│   ├── content/
│   │   ├── index.ts             # 入口：按域名选 Adapter，装配引擎与抽屉
│   │   ├── adapters/
│   │   │   ├── base.ts          # 通用块切分（含 <br> 行块 / 多要点 / 嵌套列表）/ 克隆清洗 / 公式替换 / CodeMirror 压平
│   │   │   ├── chatgpt.ts       # ChatGPT SELECTORS（旧布局 + 2026 新布局）+ 轮次/角色/标题提取
│   │   │   └── gemini.ts        # Gemini SELECTORS + 自定义元素解析
│   │   ├── core/
│   │   │   ├── selection-engine.ts  # 覆盖层渲染 / 选择模式 / 点击选取 / 批注 / 导出 / 发送任务
│   │   │   ├── storage.ts           # chrome.storage.local 封装（按会话隔离）
│   │   │   ├── mutation-guard.ts    # MutationObserver 300ms 防抖 + SPA URL 检测
│   │   │   └── markdown-builder.ts  # Turndown 封装：Clean MD / Agent Pack / JSON
│   │   └── ui/
│   │       ├── floating-drawer.ts   # Shadow DOM 悬浮球 + 抽屉
│   │       └── styles.css           # 注入宿主页面的 td-* 样式
│   └── popup/                   # 极简插件弹窗（平台状态、本地统计、使用说明）
├── docs/                        # README 截图（e2e-*.png 为真实 Chrome 截图）
├── release/                     # npm run package 产出的可分发 zip
├── dist/                        # 构建产物（加载此目录）
├── vite.config.ts               # 构建 popup + 拷贝 public
└── vite.content.config.ts       # 构建 content.js + content.css
```

## 架构要点

1. **Selector 隔离**：所有站点相关的 CSS 选择器集中在 `chatgpt.ts` / `gemini.ts` 顶部的 `SELECTORS` 常量中；业务逻辑不出现任何站点选择器。
2. **适配器基类**：`BaseAdapter` 负责与站点无关的通用逻辑：
   - 内容块切分：`p`、`ul/ol > li`、`pre`、表格、引用、标题；「代码块外壳」（语言标签 + 复制按钮 + `pre`）整体识别为一个 `code` 块；
   - 细化切分：段落 / 列表项按 `<br>` 拆成行块（`lineIndex` / `lineCount`）；多个块级 `div` 要点逐个子块化（父容器用 `excludeChildIndexes` 排除子块）；松散列表项的 `<p>` 多行拆成多个 `list_item`；嵌套列表拆成父要点 + 子要点；
   - 克隆清洗：`cloneNode(true)` 后在副本上按 `lineIndex` / `excludeChildIndexes` 抽取目标行或剔除子块，再替换公式、移除按钮 / 图标 / 本插件 UI，**永不修改宿主 DOM**；
   - 标题兜底：站点标题缺失时取首条用户提问前 40 字。
3. **稳定标识**：每个块带 `turn-{turnIndex}-block-{blockIndex}`；单块元素写入 `data-td-block-id` / `data-td-type` / `data-td-role`（同一元素拆出多个行块时只保留 `td-line-host` 标记，不写单一 ID）；ChatGPT 优先采用其自带的 `conversation-turn-N` 编号，Gemini 用文档顺序。
4. **独立覆盖层（视口坐标系）**：高亮框 `.td-mark`、悬停预览框 `.td-hover-mark`、勾选控件 `.td-controls` 与「全选本条」`.td-turn-actions` 全部挂在 `html > .td-overlay`（`position: fixed`，0×0、`pointer-events: none`、`z-index: 2147480000`）下，按 `getBoundingClientRect` 的视口坐标定位，每次渲染用离线 `DocumentFragment` + `replaceChildren()` 原子替换；因此表格、代码块、自定义元素都能正常挂载，且不会向宿主内容元素内注入任何节点。控件布局内置占位避让：相邻行 / 相邻块的控件、批注框、全选条两两不重叠；窄视口自动收进内容内侧且不撑出横向滚动条。
5. **滚动跟随与裁剪**：`document` 捕获阶段 + `window` 监听 `scroll`（`passive`，rAF 节流）重新调用 `layoutOverlay()`；`clipRectFor()` 沿祖先链记忆化求交所有 `overflow !== visible` 的滚动 / 裁剪容器，高亮或控件超出视口或裁剪区时用内联 `!important` 的 `display: none` 隐藏（选择模式下 CSS 规则带 `!important`，普通内联样式压不过），滚回可视区自动恢复。
6. **选择模式与点击选取**：`<html data-td-selecting="true">` 控制控件显隐；选择模式下在捕获阶段监听点击，用 `lineIndexAtPoint` 精确命中行块（悬停预览同源），点击段落 / 某一句 / 表格即切换选中，并拦截链接跳转与文本选择。引擎对外暴露 `startSelecting()` / `finishSelecting()`（退出并开抽屉）/ `cancelSelecting()`（仅退出）/ `toggleSelecting()`，`Esc` 走取消。
7. **Trusted Types 安全构造**：扩展内不出现任何 `innerHTML` / `outerHTML` / `insertAdjacentHTML` 字符串赋值，Shadow DOM 模板、图标、覆盖层全部用 DOM API 构造，确保在 `require-trusted-types-for 'script'` 的页面（ChatGPT）中不会抛错中断初始化。
8. **流式输出兼容**：扫描时对已勾选片段刷新 Markdown 快照（导出前也会再刷新一次），因此流式过程中提前勾选也不会导出半截内容。
9. **发送任务**：`sendTask()` 复用 Agent Pack 生成器，WorkBuddy 走任务深链（不传 `model`，即默认模型），DSH 走「先同步写剪贴板（`copyToClipboardSync`）+ 再唤起 `dsh://open`」降级（避免窗口失焦后剪贴板写入被拒）；唤起前派发可取消的 `thoughtdistill:launch` 事件并写入 `html[data-td-last-launch]`，便于宿主脚本或自动化测试拦截。
10. **样式隔离**：抽屉与浮窗位于 Shadow DOM（`:host { all: initial }` + 自带主题变量，跟随系统深浅色）；宿主页面的覆盖层 / 批注框使用 `td-` 前缀 + `!important` 重置，避免被 Tailwind / Angular Material 污染。
11. **样式注入走 manifest**：`content.css` 通过 `content_scripts.css` 由浏览器原生注入，不受站点 CSP `style-src` 限制。
12. **零网络请求**：代码中没有任何 `fetch / XHR / WebSocket / sendBeacon`，字体使用系统字体，图标本地打包。
13. **诊断能力**：`SelectionEngine.scan()` 整体 try/catch 并记录 `lastScanError`，异常时仍保证浮窗可打开；`collectDiagnostics()`（基类 + ChatGPT / Gemini 各自实现）输出布局类型（`legacy` / `modern` / `unknown`）、选择器命中计数、角色分布、CodeMirror / `data-d-block` / 新布局单元计数与轮次数；识别不到任何内容块时抽屉空状态显示「复制诊断信息」按钮，一键写入剪贴板并 toast；扫描摘要变化时写入 `chrome.storage.local` 的 `td:diag:last`（不含正文）。
14. **新布局内容还原**：`flattenCodeMirror()` 在克隆副本上把 CodeMirror 压平为 `<pre><code>`（优先取 `[data-code-block]` 的 `data-markdown-copy-text` 原始源码，其次逐 `.cm-line` 拼接，语言取 `.cm-content[data-language]`）；`replaceMathNodes()` 新增 `[data-math-source]` 处理；`BaseAdapter.collectElement()` 提供 `classifyElement()` 钩子把 `[data-d-component="title"]` 归类为标题块（非标题标签时按 `###` 输出）；`cleanClone()` 统一按「压平 CodeMirror → 替换公式 → 剔除噪点」顺序执行。

## 隐私与数据

- 权限仅申请 `storage`；`host_permissions` 仅 `chatgpt.com`、`chat.openai.com`、`gemini.google.com`。
- 所有勾选与批注只写入本机 `chrome.storage.local`，Key 形如 `td:chatgpt:{conversationId}`。
- 剪贴板只在你主动点击「复制 / 发送到 DSH」时写入；无任何网络请求、无统计埋点。
- 卸载扩展或在 `chrome://extensions` 中清除扩展数据即可彻底删除。
- 完整说明见 [PRIVACY.md](PRIVACY.md)。

## 开发、测试与打包

```bash
npm run typecheck   # tsc --noEmit
npm test            # jsdom 冒烟测试（16 组断言，无需浏览器）
npm run build       # typecheck + 构建 dist/
npm run e2e         # 真实 Chrome 端到端测试（142 项断言，需先 build）
npm run package     # 打包 dist → release/thought-distill-0.4.2.zip
npm run preview:ui  # 构建 scripts/preview/dist 视觉自测页（模拟 ChatGPT 页面 + 真实引擎）
```

`npm test` 覆盖：ChatGPT 旧布局与 **2026 新布局（`data-content-search-unit-key` / `data-markdown-text-style` / `data-d-block` / CodeMirror / `data-math-source` / 表格）** 夹具解析、内容块 Markdown 转换（含代码语言、GFM 表格、KaTeX 公式、噪点清洗）、**细化选择（`<br>` 行块 / 多 div 要点 / 松散与嵌套列表 / 行块独立导出 / 表格控件）**、三种导出格式与 JSON Schema、刷新恢复、SPA 会话隔离、`pending → 真实 ID` 迁移、全选/取消本条、清空、**选择模式（浮窗开合 / 开始 / 完成 / 取消 / 点击段落本体 / Esc 退出）**、**发送任务（WorkBuddy 深链默认模型 / 8000 字截断 / DSH 同步唤起 + 复制 + 唤起被拦截时的降级 toast）**、**空状态诊断按钮与 `td:diag:last` 落盘**，以及 Shadow DOM 抽屉的渲染与全部交互回调、popup 本地统计、标题兜底剔除插件注入的 UI 文本。

### 真实 Chrome 端到端验证（`npm run e2e`）

E2E 用 `puppeteer-core` 启动本机 Chrome（默认 `C:/Program Files/Google/Chrome/Application/chrome.exe`，可用环境变量 `CHROME_PATH` 指定），以 `enableExtensions: [dist]` 加载未打包扩展，并通过本地 HTTPS 夹具服务器（`--host-resolver-rules` 把 `chatgpt.com` / `gemini.google.com` 指向 `127.0.0.1`，自签证书仅用于测试）提供对话页。**不访问真实站点、不依赖账号**，可离线复现。

> 首次运行会在 `scripts/e2e/certs/` 自动用 `openssl` 生成自签测试证书（该目录已加入 `.gitignore`，不随仓库分发）；监听 443 端口可能需要管理员权限。

已在 Chrome 159.0.8154.113（headless）验证通过 **142 项断言**：

| 阶段 | 覆盖内容 |
| --- | --- |
| 扩展加载 | `chrome://extensions-internals` 确认 ThoughtDistill 已加载且启用 |
| ChatGPT 交互 | 默认无任何常驻控件；点击「开始选择」进入选择模式（22×22 大控件 + 提示条）；未开启选择模式点击段落不误选；**真实鼠标点击段落本体选中 / 取消**；用户气泡左侧控件；覆盖层复选框点击；内联批注与抽屉实时同步；「全选本条 / 取消本条」 |
| 窄视口与表格 | 720px 宽度下控件自动收进内容内侧、全部在视口内且无横向滚动条；**直接点击表格即可框选** |
| 发送任务 | 拦截 `thoughtdistill:launch` 校验 `workbuddy-ai://task?action=start&prompt=…` 深链（无 `model` 参数、Agent Pack 完整）；DSH 校验 `dsh://open` 被唤起、toast 含 `已复制` 与 `手动切换`；被 `preventDefault` 拦截时 toast 降级为 `未能唤起 DSH` 且仍完成复制 |
| 持久化 | `chrome.storage.local` 的 Key、标题、items 顺序、代码围栏 / GFM 表格快照、批注 |
| 抽屉 | 选择中再次点击浮窗 → 退出并打开抽屉、统计、标题、卡片顺序与元信息、抽屉内编辑批注并落盘、关闭恢复 |
| 三种导出 | 真实下载 Clean MD / Agent Pack / JSON 并逐项校验文件名、模板约束、片段顺序、噪点清洗、Schema；复制到系统剪贴板并读回校验 |
| 刷新恢复 | 重新加载页面后勾选高亮、批注标记与抽屉内容完整恢复（默认仍不显示常驻控件） |
| SPA 隔离 | `pushState` + 替换正文 + `popstate` 切换会话：状态互不串扰、旧 UI 清理、切回完整恢复、标题兜底；抽屉二次确认清空只影响当前会话 |
| Gemini 全流程 | 注入 6 个复选框、选择模式下「全选本条」与控件错开落在留白区、勾选代码块、批注、Agent Pack 含 `python` 标识、JSON meta、刷新恢复、SPA 隔离 |
| popup | 跨平台统计（会话 / 片段 / 批注）与最近会话列表 |
| pending 迁移 | 新对话 `/` 勾选写入 `td:chatgpt:pending`，拿到 `/c/{id}` 后迁移为真实 Key，导出 `conversation_id` 正确 |
| 细化选择 | 点击段落某一行只选该行；相邻句子各自选中且控件不重叠；两个行块批注框按序插入且不与控件重叠；表格点击框选；多 div 要点 / 松散列表行 / 嵌套列表子要点单独选中；抽屉快照只含所选行且保留 `**加粗**` / `- ` 前缀 / GFM 表格 |
| 滚动跟随 / Trusted Types / 浮窗语义 | 带 `Content-Security-Policy: require-trusted-types-for 'script'` 的夹具页正常挂载 15 个复选框、抽屉无 `innerHTML` 依赖；空闲浮窗只有统计胶囊 + 开始选择，点统计胶囊直接开面板；选择中显示进度 + 完成 + 取消；覆盖层为 `position: fixed` 且贴合正文（误差 ≤ 1.5px）；内部滚动容器滚动 160px 与 `window` 滚动 60px 后高亮 / 控件跟随；滚出滚动容器可视区自动隐藏、滚回恢复；`取消` 只退出不打开面板且保留已选、`完成` 打开面板 |
| ChatGPT 2026 新布局 | 无 `data-message-author-role` / `conversation-turn-*` 的夹具页注入 15 个复选框；点击 `data-d-block` 段落本体只选中该段；点击 CodeMirror 代码块选中代码块并导出为带 `python` 标识的围栏代码；点击表格单元格框选并导出 GFM 表格；抽屉片段不含 sr-only 角色标签 / Copy 按钮文字；扫描诊断 `td:diag:last` 记录 `layout=modern / turns=4 / blocks=15` |
| 健康检查 | 全程无未捕获的页面脚本错误 |

E2E 同时产出真实截图：`docs/e2e-chatgpt.png`、`docs/e2e-drawer.png`、`docs/e2e-rich.png`（细化选择）、`docs/e2e-new-layout.png`（2026 新布局）、`docs/e2e-gemini.png`、`docs/e2e-gemini-drawer.png`。

## 站点改版热修指南

ChatGPT / Gemini 前端改版后若勾选框消失或错位，通常只需改一个文件里的 `SELECTORS`（均在 `src/content/adapters/chatgpt.ts` / `gemini.ts` 顶部）：

| 现象 | 优先检查 |
| --- | --- |
| 整页没有任何复选框 | 先看 `td:diag:last` 或「复制诊断信息」里的 `layout` 与 `turns`：旧布局看 `SELECTORS.turnCandidates`；新布局（`layout=modern`）看 `unitCandidates`（`[data-content-search-unit-key]` / `[data-chatgpt-search-unit-key]`）、`turnWrapperCandidates`（`[data-turn-key]`）、`assistantContentCandidates[0]`（`[data-markdown-text-style="assistant-message"]`）、`userContentCandidates[0]`（`[data-user-message-bubble="true"]`）的命中数 |
| 只有助手回复、没有用户提问 | `SELECTORS.assistantContentCandidates` / `userContentCandidates`（ChatGPT 新布局为 `[data-markdown-text-style="assistant-message"]` / `[data-user-message-bubble]`）；`assistantContent` / `userContent`（Gemini，当前为 `message-content` / `.query-text`） |
| 新布局下代码块被拆碎 / 导出乱码 | 确认代码块仍是 CodeMirror：`[data-code-block="true"]` 内的 `.cm-editor > .cm-content[data-language] > .cm-line`；`base.ts` 的 `flattenCodeMirror()` 负责压平为 `<pre><code>`，`getBlockLanguage()` 读取 `.cm-content[data-language]` |
| 新布局下段落没被识别 / 标题没输出 `###` | 正文语义块依赖 `[data-d-block]` / `[data-d-component="text|title|math|code"]`；标题容器走 `ChatGPTAdapter.classifyElement()`（`SELECTORS.headingBlock`），非 `<h1>`–`<h6>` 时按 `###` 输出 |
| 代码块被拆成“语言标签 + 代码”两块 | `looksLikeCodeWrapper` 的文本阈值，或把新外壳加入 `SELECTORS.noise` |
| 导出里混入按钮文字 | 把对应按钮 / 工具栏选择器加入 `SELECTORS.noise` |
| 代码块没有语言标识 | `SELECTORS.codeLanguageLabel`，或检查 `code` 的 `language-*` 类名 |
| 复选框被裁切 / 压到正文上 / 表格无法框选 | 检查 `styles.css` 中 `.td-overlay` 的 `z-index` 与 `.td-controls` 的显示规则（需 `html[data-td-selecting='true']`）；控件坐标由 `SelectionEngine.layoutOverlay()` 按块 / 行矩形计算，不再依赖宿主元素的 `position` / `overflow` |
| 某一段话分点没有拆开 | 检查站点是否用 `<br>` 或块级子元素分行；`base.ts` 的 `getLineRanges()` / `blockishChildren()` / `collectListItem()` 负责行块与子块切分，可在夹具 `CHATGPT_RICH_HTML` 中对照回归 |
| 新对话 / 无标题会话的标题混入「全选本条」 | 标题兜底走 `fallbackTitleFromTurns()`，读取前会克隆并移除 `[data-td-ui="true"]` |
| 发送到 WorkBuddy 没反应 | 确认系统已注册 `workbuddy-ai://`（或旧版 `workbuddy://`）协议；唤起前会派发 `thoughtdistill:launch` 事件，可用 `html[data-td-last-launch]` 查看实际 URL |
| 发送到 DSH 没反应 / 任务没进去 | 确认系统已注册 `dsh://` 协议（DSH 桌面端安装时写入）。0.4.1 起剪贴板在唤起 DSH **之前**同步写入，不会再因窗口失焦丢内容；若粘贴仍是旧内容，检查是否有剪贴板管理工具（如 Ditto / Windows 剪贴板历史）拦截了 `execCommand('copy')`，或改用抽屉底部「复制 Agent Pack」再粘贴 |
| 高亮框 / 控件不随滚动移动，或悬浮在侧栏 / 顶栏上 | 覆盖层必须是 `position: fixed` 并挂在 `html > .td-overlay` 下，定位全部取 `getBoundingClientRect()` 视口值；滚动重排由 `handleScroll()` 监听捕获阶段 `scroll`（rAF 节流）触发；若站点改为 `transform` 滚动（虚拟列表 `translateY`），需确认 `blockBounds()` 与 `clipRectFor()` 仍能取到正确的视口矩形 |
| ChatGPT 页面完全没有浮窗 / 控件 | 先看 DevTools Console 是否有 CSP / Trusted Types 报错——扩展内禁止任何 `innerHTML` 字符串赋值，必须用 DOM API 构造 |
| 浮窗正常但识别不到任何内容块 | 打开抽屉点空状态里的「复制诊断信息」，查看 `turnCandidates` / `assistantContentCandidates` / 角色计数的命中数，再按上表调整 `SELECTORS` |

调试方式：在对话页打开 DevTools Console，筛选 `[采思]` 日志；或临时把 `SELECTORS.turnCandidates` 放宽后在 Elements 面板确认新结构，再跑 `npm run e2e` 回归。

## 已知限制

- 依赖站点 DOM 结构，属于此类插件的固有风险；已通过 `SELECTORS` 集中化、多级候选兜底与真实 Chrome E2E 把热修 / 回归成本降到最低。夹具页覆盖了两种平台的结构，但无法替代真实账号页面的持续验证；站点大改版后请按上方热修指南更新选择器。
- 超长对话若被站点虚拟化（历史轮次不在 DOM 中），这些轮次仍保留在抽屉与导出中（使用已存快照），但在页面上无法重新勾选 / 取消。2026 新布局默认只挂载视口附近的消息，且 `fallback-turn-N` 只在当前渲染窗口内计数，因此新布局的 `turn-N` 编号按当前已挂载消息的文档顺序生成——向上滚动加载更早的历史后，新增消息的编号可能整体前移（旧布局沿用站点自带的 `conversation-turn-N` 不受影响）。
- 用户消息中的图片 / 附件不会进入导出，仅提取文本与正文内容块。
- 选择模式下点击正文用于选取，期间会临时禁用文本选择（按 `Esc` 或点浮窗 `取消` 即可退出并正常复制）。
- WorkBuddy 深链只能把任务**预填**到新任务输入框（桌面端深链不提供自动发送能力），使用默认模型，确认后按回车执行；任务包超过 8000 字符时 prompt 会被截断，完整内容自动复制到剪贴板。
- DSH（DeepSeek Harness）桌面端目前只支持 `dsh://open` 聚焦窗口（Windows 下第二实例不读取 URL），且其本地 RPC 网关（`dsh-api-gateway` / `dsh-api-remote-access`）为带鉴权的 WebSocket，扩展无法在无配对令牌的情况下直接提交任务。因此「发送到 DSH」为**先同步写入剪贴板 + 再唤起窗口 + 明确提示在 DSH 输入框 `Ctrl+V` 后回车执行**；如后续 DSH 增加任务深链或本地提交接口，只需调整 `selection-engine.ts` 的 `sendTask()`。
- P1（规划中，未实现）：AI 自动聚类去重与大纲重构、插件内对接本地 Agent / LLM、自定义导出模板与 Obsidian / Logseq / Notion 适配器、Claude / DeepSeek 等更多平台。

## 更新记录

### v0.4.2

- **中文名定为「采思」**：取代 0.4.1 的「思萃」（“萃”字不常用、不好打）。扩展名 `采思 ThoughtDistill`、short_name `采思`、悬浮抽屉品牌区 logo「采」+ 名称「采思」、popup 标题、README、日志前缀 `[采思]` 与导出文件名兜底 `采思` 全部同步；存储 Key 与 DOM 挂载点保持不变。
- **浮窗不再横向挡正文**：空闲态改为纵向堆叠、右对齐——「开始选择」在上，「已选 X 段 · Y 批注」统计胶囊在其下方；选择中仍为横向一行（进度标签 + 完成 + 取消）。DOM 顺序同步为「开始选择 → 统计胶囊」，Tab 顺序与视觉一致。
- 测试：真实 Chrome E2E 新增空闲浮窗纵向布局断言（开始选择在统计胶囊上方、右边缘对齐、互不重叠）。

### v0.4.1

- **修复「发送到 DSH 后剪贴板里没有内容」**：原来先唤起 `dsh://open` 再 `await navigator.clipboard.writeText()`；DSH 抢占窗口焦点后页面失焦，Clipboard API 以 `Document is not focused` 拒绝写入，`execCommand('copy')` 兜底同样失败。现在改为**先在点击手势的同步调用栈内写入剪贴板**（`copyToClipboardSync()`：隐藏 textarea + `execCommand('copy')`，写入后立即移除并还原宿主输入框焦点），**再唤起 DSH**；同步写入被站点策略拦截时才退回异步 Clipboard API（同样在唤起之前完成）。toast 会报出复制的字数：`已复制任务包（N 字）并唤起 DSH：在输入框 Ctrl+V 后回车执行`。
- **中文名**：先定名「思萃」（0.4.2 起改为「采思」），扩展名、悬浮抽屉品牌区、popup 标题、README 统一为「采思（ThoughtDistill）」；导出文件名兜底与日志前缀同步为 `采思` / `[采思]`（存储 Key 与 DOM 挂载点保持不变，不影响已保存的勾选与批注）。
- 测试：冒烟测试新增「先同步写剪贴板、再唤起 dsh://open」的顺序断言（16 组全部通过）；真实 Chrome E2E 142 项断言全部通过。

### v0.4.0

- **修复 ChatGPT 2026 新布局（Chat / Work）下没有任何可选内容**：新布局移除了 `data-message-author-role` 与 `conversation-turn-*`，导致适配器命中为 0。现已新增完整的新布局适配：消息单元 `[data-content-search-unit-key]` / `[data-chatgpt-search-unit-key]`、轮次包裹 `[data-turn-key]`、角色标签 `h4[data-conversation-role]`、用户气泡 `[data-user-message-bubble]`、助手正文 `[data-markdown-text-style="assistant-message"]`、语义块 `[data-d-block]` / `data-d-component="text|title|math|code"`，并自动排除切换会话时隐藏的旧 `.thread-scroll-container`；旧布局路径保持不变。
- **CodeMirror 6 代码块**：`flattenCodeMirror()` 在克隆副本上把 `.cm-editor` 压平为 `<pre><code>`（优先 `data-markdown-copy-text` 原始源码，其次逐 `.cm-line` 拼接，语言取 `.cm-content[data-language]`），导出保留语言标识与缩进。
- **公式 / 标题 / 噪点**：支持新版 `[data-math-source]`（含 `data-math-display`）公式宿主；`[data-d-component="title"]` 非标题标签时按 `###` 输出；剔除 `[data-code-block-preview]`、`[data-conversation-role]`、`[data-markdown-copy="exclude"]`、CodeMirror 浮层等噪点。
- **诊断落盘**：每次扫描摘要变化时把 `td:diag:last`（布局类型 `legacy` / `modern` / `unknown`、选择器命中计数、`modern` 各项计数、轮次数、块数量、扫描错误；不含正文）写入 `chrome.storage.local`，真实环境无需开控制台即可确认识别情况。
- 测试：新增 `CHATGPT_NEW_HTML` 夹具（两轮对话 / 15 个块：`<br>` 行块、`data-d-block` 段落、标题、列表、CodeMirror 代码块、块级与行内公式、`data-math-source`、表格、引用、sr-only 角色标签、Copy 按钮噪点）；冒烟测试扩到 **16 组**，真实 Chrome E2E 扩到 **142 项断言**（新增第 12 节：注入 15 个复选框、点击段落 / CodeMirror / 表格、抽屉校验代码语言与 GFM 表格、`td:diag:last` 落盘）。

### v0.3.0

- **修复高亮不随滚动**：覆盖层改为 `position: fixed` 视口坐标系 + 挂在 `<html>` 下 + 捕获阶段 `scroll` 监听（rAF 节流）+ 祖先裁剪容器求交，高亮 / 控件随内部滚动容器与 `window` 滚动实时贴合，滚出可视区自动隐藏。
- **修复 ChatGPT 网页端无任何可选内容**：全部 UI 改为纯 DOM API 构造（兼容 Trusted Types CSP），覆盖层每次用 `DocumentFragment` 原子替换；ChatGPT 适配器增加多级候选兜底与角色推断；`scan()` 异常兜底；新增「复制诊断信息」。
- **修复发送到 DSH 不成功**：改为先同步唤起 `dsh://open` 再复制完整 Agent 任务包（避免 `await` 丢失用户手势），toast 分三态给出明确操作指引与降级提示。
- **浮窗按钮语义拆分**：空闲态 = 统计胶囊（开合抽屉）+ 开始选择；选择中 = 进度标签 + 完成（退出并开抽屉）+ 取消（仅退出，`Esc` 同效）。
- 测试：冒烟 15 组、真实 Chrome E2E 133 项断言全部通过（新增 Trusted Types 夹具页与滚动跟随、浮窗语义断言）。

### v0.2.0

- 细化选择到行 / 要点（`<br>` 行块、多 `div` 要点、松散 / 嵌套列表）；相邻句子的勾选控件与批注框不再重叠；表格可直接点击框选；选择模式默认不显示常驻控件、点击浮窗启用、点击段落本体即可选取；新增发送任务到 WorkBuddy / DSH。

### v0.1.0

- 首个可交付版本：ChatGPT / Gemini 双适配器、段落勾选与内联批注、Shadow DOM 浮窗与抽屉、Clean MD / Agent Pack / JSON 三种导出、`chrome.storage.local` 按会话隔离与 `pending` 迁移。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎 Issue / PR 与自由分发（请保留版权与许可声明）。

- 仓库：<https://github.com/yang11235/thought-distill>
- 问题反馈：<https://github.com/yang11235/thought-distill/issues>
- 隐私政策：[PRIVACY.md](PRIVACY.md)
