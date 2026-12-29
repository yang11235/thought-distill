# 采思（ThoughtDistill）

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Chrome](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4.svg)](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3)

> 采撷所思，提炼成章 —— 在 ChatGPT / Gemini 对话中摘取干货、写批注，一键导出或发给 Agent。

采思是一款 **100% 本地运行** 的 Chrome 扩展：在 ChatGPT / Gemini 的多轮对话里按段落、句子甚至表格勾选有用的内容，给片段写批注，再导出成干净的 Markdown 笔记、Agent 任务包或 JSON，也可以直接发送任务到 WorkBuddy / DSH。

![采思悬浮抽屉](docs/e2e-drawer.png)

## 功能

- **精细选择**：按段落 / 句子 / 要点 / 表格 / 代码块勾选；默认页面没有任何常驻控件，点右下角「开始选择」后才显示大尺寸勾选框，也可以直接点击正文选中。点击选中整段，**按住拖动只摘录拖过的那部分文字**（双击选词同样按部分摘录，跨段会自动拆成多条）。
- **内联批注**：勾选后点铅笔即可写批注，批注会作为「指令」一起带进导出内容。
- **三种导出**：
  - **Clean MD**：干净 Markdown 笔记，批注以引用块附在段落下方；
  - **Agent Pack**：带「严格保真 / 禁止扩写」约束的 Agent 任务包；
  - **JSON**：结构化数据，方便脚本或 Agent 直接消费。
- **发送任务**：一键发送到 WorkBuddy（深链预填任务，默认模型）或 DSH（自动复制任务包并唤起窗口，粘贴回车执行）。
- **适配真实页面**：同时支持 ChatGPT 新旧两套 DOM 布局（含 CodeMirror 6 代码块、公式、表格）与 Gemini；高亮和控件随页面滚动实时跟随，滚出可视区自动隐藏。
- **本地保存**：勾选与批注存在浏览器本地，刷新不丢，不同对话互相隔离。
- **零网络请求**：不联网、不收集数据、不需要账号。

![页面勾选效果](docs/e2e-chatgpt.png)

## 安装

**方式一：下载安装包（推荐）**

1. 到 [Releases](https://github.com/yang11235/thought-distill/releases) 下载最新 zip 并解压；
2. 打开 `chrome://extensions`，开启右上角「开发者模式」；
3. 点击「加载已解压的扩展程序」，选择解压后的目录（`manifest.json` 所在目录）。

**方式二：从源码构建**

```bash
git clone https://github.com/yang11235/thought-distill.git
cd thought-distill
npm install
npm run build
```

然后在 `chrome://extensions` 中「加载已解压的扩展程序」，选择本项目的 `dist/` 目录。

安装后打开 [chatgpt.com](https://chatgpt.com) 或 [gemini.google.com](https://gemini.google.com) 的任意对话页，右下角会出现「开始选择」和「已选 0 段 · 0 批注」。

## 使用

1. 点击右下角 **开始选择** 进入选择模式；
2. 直接点击段落、某一句、表格或代码块即可选中 / 取消（右侧也有勾选框）；按住鼠标拖动可以只选中拖过的那部分文字；
3. 点勾选后的 **铅笔** 写批注；
4. 点浮窗 **完成** 退出并打开抽屉，**取消** 或 `Esc` 只退出选择（已选保留）；
5. 在抽屉里预览、移除片段，然后在底部：
   - **导出**：复制或下载 Clean MD / Agent Pack / JSON；
   - **发送任务**：发送到 WorkBuddy 或 DSH。

| 操作 | 位置 |
| --- | --- |
| 开始 / 完成 / 取消选择 | 右下角浮窗 |
| 选中 / 取消片段 | 选择模式下点击正文，或点右侧勾选框 |
| 只摘录部分文字 | 选择模式下按住鼠标拖动选字（或双击选词） |
| 全选 / 取消本条 | 每条回复右侧「全选本条 / 取消本条」 |
| 添加 / 编辑批注 | 勾选后的铅笔按钮，或抽屉卡片里的输入框 |
| 预览、移除、清空、导出、发送任务 | 点击「已选 X 段 · Y 批注」或「完成」打开抽屉 |

> 刷新页面后勾选和批注会自动恢复；清空需要二次确认。

## 隐私

- 仅申请 `storage` 权限，以及 `chatgpt.com`、`chat.openai.com`、`gemini.google.com` 三个站点的访问权限；
- 所有数据只保存在本机浏览器里，扩展不发起任何网络请求；
- 卸载扩展或在 `chrome://extensions` 中清除扩展数据即可彻底删除。

详见 [PRIVACY.md](PRIVACY.md)。

## 开发

```bash
npm run typecheck   # 类型检查
npm test            # jsdom 冒烟测试（17 组断言）
npm run build       # 构建 dist/
npm run e2e         # 真实 Chrome 端到端测试（需先 build，本机安装 Chrome 与 openssl）
npm run package     # 打包为 release/thought-distill-<version>.zip
```

E2E 通过本地 HTTPS 夹具页模拟 ChatGPT / Gemini，不访问真实站点；首次运行会自动生成测试用自签证书到 `scripts/e2e/certs/`。

## 开源协议

基于 [MIT License](LICENSE) 开源，欢迎 Issue / PR 与自由分发。

- 仓库：<https://github.com/yang11235/thought-distill>
- 问题反馈：<https://github.com/yang11235/thought-distill/issues>
