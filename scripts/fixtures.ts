/**
 * 测试夹具：模拟 ChatGPT / Gemini 对话页的 DOM 结构（供 jsdom 冒烟测试与真实 Chrome E2E 测试共用）。
 * 结构尽量贴近真实页面：轮次容器、消息节点、markdown 正文、代码块外壳与“Copy code”按钮、
 * GFM 表格、KaTeX 公式、回复操作按钮等噪点。
 */

export const CHATGPT_HTML = `<!doctype html><html><head><title>ThoughtDistill 设计讨论 - ChatGPT</title><style>
  /* 模拟真实 ChatGPT 的居中正文栏（两侧留白），供控件挂载与窄视口兜底测试 */
  body { margin: 0; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 15px; line-height: 1.6; }
  main { max-width: 760px; margin: 0 auto; padding: 24px 0 120px; }
  h3 { margin: 8px 0 12px; }
  p { margin: 10px 0; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d1d5db; padding: 4px 8px; }
  blockquote { margin: 10px 0; padding: 2px 12px; border-left: 3px solid #d1d5db; color: #4b5563; }
  .contain-inline-size { border: 1px solid #e5e7eb; border-radius: 10px; margin: 10px 0; }
  .contain-inline-size > div:first-child { display: flex; justify-content: space-between; padding: 6px 10px; background: #f9fafb; font-size: 12px; }
  .contain-inline-size pre { margin: 0; padding: 10px 12px; background: #f3f4f6; overflow: auto; }
  .agent-turn-actions { display: flex; gap: 8px; padding-top: 6px; }
</style></head><body>
<main>
  <section data-testid="conversation-turn-1">
    <!-- 模拟真实 ChatGPT 的右对齐用户气泡：左侧留出空白区，供复选框 / “全选本条”挂载 -->
    <div data-message-author-role="user" data-message-id="u1" style="display:flex;justify-content:flex-end;padding-left:240px">
      <div class="whitespace-pre-wrap" style="max-width:560px">请帮我梳理 ThoughtDistill 的核心设计，并给出一个 JSON 示例。</div>
    </div>
  </section>
  <section data-testid="conversation-turn-2">
    <div data-message-author-role="assistant" data-message-id="a1">
      <div class="markdown prose">
        <h3>核心设计</h3>
        <p>核心观点：将<strong>批注</strong>同时作为人类备忘和 Agent 的 Prompt 输入，见 <a href="https://example.com/design">设计说明</a> 与 <code>in-situ</code> 理念。</p>
        <p>筛选后仅占约 30%，但需要保证<em>严格保真</em>。</p>
        <ul>
          <li>段落级勾选</li>
          <li>批注即指令</li>
        </ul>
        <ol>
          <li>第一步</li>
          <li>第二步</li>
        </ol>
        <blockquote><p>不新增废话。</p></blockquote>
        <div class="contain-inline-size rounded-2xl">
          <div class="flex items-center justify-between"><span>json</span><button>Copy code</button></div>
          <div class="overflow-y-auto"><pre><div class="code"><code class="hljs language-json">{
  "key": "value"
}</code></div></pre></div>
        </div>
        <p>表格如下：</p>
        <table><thead><tr><th>模式</th><th>用途</th></tr></thead><tbody><tr><td>Clean MD</td><td>纯净笔记</td></tr><tr><td>Agent Pack</td><td>严格保真</td></tr></tbody></table>
        <p>公式：<span class="katex"><span class="katex-mathml"><math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">E = mc^2</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">E=mc2</span></span> 很重要。</p>
        <p>块级公式：</p>
        <div class="katex-display"><span class="katex"><span class="katex-mathml"><math><annotation encoding="application/x-tex">\\sum_{i=1}^n i = \\frac{n(n+1)}{2}</annotation></math></span><span class="katex-html" aria-hidden="true">Σ</span></span></div>
        <div class="agent-turn-actions"><button data-testid="copy-turn-action-button">Copy</button></div>
      </div>
    </div>
  </section>
</main>
</body></html>`;

export const CHATGPT_CONV_2_HTML = `<!doctype html><html><head><title>另一个会话 - ChatGPT</title></head><body>
<main>
  <section data-testid="conversation-turn-1">
    <div data-message-author-role="user"><div class="whitespace-pre-wrap">第二个会话的问题</div></div>
  </section>
  <section data-testid="conversation-turn-2">
    <div data-message-author-role="assistant">
      <div class="markdown"><p>第二个会话的回答。</p></div>
    </div>
  </section>
</main>
</body></html>`;

/**
 * 细化选择夹具：
 * - 一段话里用 <br> 分出的多个要点（应拆成可单独勾选的行块）；
 * - 多个 div 组成的要点列表；
 * - 松散列表项（<li><p>要点一<br>补充</p></li>）与嵌套列表（父要点 + 子列表）；
 * - 相邻句子 / 段落 + 表格（表格必须能正常挂控件并框选）。
 */
export const CHATGPT_RICH_HTML = `<!doctype html><html><head><title>细化选择测试 - ChatGPT</title><style>
  body { margin: 0; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 15px; line-height: 1.6; }
  main { max-width: 760px; margin: 0 auto; padding: 24px 0 120px; }
  p { margin: 10px 0; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d1d5db; padding: 4px 8px; }
</style></head><body>
<main>
  <section data-testid="conversation-turn-1">
    <div data-message-author-role="user" style="display:flex;justify-content:flex-end;padding-left:240px">
      <div class="whitespace-pre-wrap" style="max-width:560px">请整理这份清单</div>
    </div>
  </section>
  <section data-testid="conversation-turn-2">
    <div data-message-author-role="assistant" data-message-id="rich-a1">
      <div class="markdown prose">
        <p>总览：这段话下面用换行分了三个要点，需要能分别勾选。<br>第一点：先<strong>框选</strong>关键句；<br>第二点：再写批注指令；<br>第三点：最后导出任务包。</p>
        <div class="points"><div>要点 A：保留原句</div><div>要点 B：去掉套话</div></div>
        <ul>
          <li><p>松散要点一<br>补充说明一</p></li>
          <li>普通要点</li>
        </ul>
        <ul>
          <li>父要点<ul><li>子要点</li></ul></li>
        </ul>
        <p>相邻句一。相邻句二。</p>
        <table><thead><tr><th>列一</th><th>列二</th></tr></thead><tbody><tr><td>甲</td><td>乙</td></tr></tbody></table>
      </div>
    </div>
  </section>
</main>
</body></html>`;

/**
 * 模拟 ChatGPT / Gemini 的真实布局特征：
 * - 正文在内部 overflow-y:auto 滚动容器里滚动（window 本身不滚动，scrollY 恒为 0）；
 * - 页面开启 Trusted Types（require-trusted-types-for 'script'），任何字符串 innerHTML 赋值都会抛错；
 * - 对话内容下方还有大段留白，可同时测试 window 滚动。
 */
export const CHATGPT_SCROLL_HTML = `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="require-trusted-types-for 'script'">
<title>滚动与 Trusted Types 测试 - ChatGPT</title><style>
  body { margin: 0; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 15px; line-height: 1.6; }
  #scroller { height: 480px; width: 900px; margin: 40px 0 0 40px; overflow-y: auto; border: 1px solid #d1d5db; padding: 0 16px; box-sizing: border-box; }
  #spacer { height: 360px; }
  #tail { height: 600px; }
  #bottom-spacer { height: 1400px; }
  main { max-width: 760px; margin: 0 auto; padding: 12px 0 40px; }
  h3 { margin: 8px 0 12px; }
  p { margin: 10px 0; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d1d5db; padding: 4px 8px; }
  blockquote { margin: 10px 0; padding: 2px 12px; border-left: 3px solid #d1d5db; color: #4b5563; }
  .contain-inline-size { border: 1px solid #e5e7eb; border-radius: 10px; margin: 10px 0; }
  .contain-inline-size > div:first-child { display: flex; justify-content: space-between; padding: 6px 10px; background: #f9fafb; font-size: 12px; }
  .contain-inline-size pre { margin: 0; padding: 10px 12px; background: #f3f4f6; overflow: auto; }
  .agent-turn-actions { display: flex; gap: 8px; padding-top: 6px; }
</style></head><body>
<div id="scroller">
  <div id="spacer"></div>
  ${extractBody(CHATGPT_HTML)}
  <div id="tail"></div>
</div>
<div id="bottom-spacer"></div>
</body></html>`;

/**
 * ChatGPT 2026 新布局（Chat / Work 灰度）：
 * - 已移除 data-message-author-role 与 conversation-turn-*；
 * - 消息单元：[data-content-search-unit-key="fallback-turn-N:M:user|assistant"]（同一元素带 data-chatgpt-search-unit-key）；
 * - 轮次包裹：[data-turn-key]，内含用户与助手两个消息单元；角色标签为 sr-only 的 h4[data-conversation-role]；
 * - 用户消息：[data-user-message-bubble="true"]；助手正文：[data-markdown-text-style="assistant-message"]；
 * - 正文语义块：data-d-component="text|title|math|code" + data-d-block；类名是带哈希的 CSS Modules，不可依赖；
 * - 代码块：CodeMirror 6（.cm-editor > .cm-content[data-language] > .cm-line），没有 <pre>；
 *   外层 [data-code-block="true"] 带 data-markdown-copy-text 原始源码，内部还有 [data-code-block-preview] 预览；
 * - 公式：.katex + annotation，或新版 [data-math-source]（可选 data-math-display）。
 */
export const CHATGPT_NEW_HTML = `<!doctype html><html><head><title>年度读书报告 - ChatGPT</title><style>
  body { margin: 0; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 15px; line-height: 1.6; }
  .thread-scroll-container { height: 640px; overflow-y: auto; }
  main { max-width: 760px; margin: 0 auto; padding: 24px 0 120px; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  p { margin: 10px 0; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d1d5db; padding: 4px 8px; }
  .cm-line { white-space: pre; font-family: ui-monospace, Consolas, monospace; }
  [data-code-block="true"] { border: 1px solid #e5e7eb; border-radius: 10px; margin: 10px 0; padding: 8px 10px; }
  blockquote { margin: 10px 0; padding: 2px 12px; border-left: 3px solid #d1d5db; color: #4b5563; }
</style></head><body>
<div class="thread-scroll-container">
<main>
  <div data-turn-key="tk-1" data-chatgpt-selection-conversation-id="conv-new-1" data-chatgpt-search-message-ids="u-1 a-1" data-talvt-turn-state="complete">
    <div data-content-search-unit-key="fallback-turn-0:0:user" data-chatgpt-search-unit-key="fallback-turn-0:0:user">
      <h4 class="sr-only" data-conversation-role="user">You said:</h4>
      <div data-user-message-bubble="true">
        <div>请帮我整理今年的读书报告，列出三个重点。<br>第二点：保留原句，不要扩写。</div>
      </div>
    </div>
    <div data-content-search-unit-key="fallback-turn-0:1:assistant" data-chatgpt-search-unit-key="fallback-turn-0:1:assistant">
      <h4 class="sr-only" data-conversation-role="assistant">ChatGPT said:</h4>
      <div data-markdown-text-style="assistant-message">
        <div data-d-block data-d-component="text"><p>今年共读完 <strong>154 本</strong>书，超额完成三年计划。</p></div>
        <div data-d-block data-d-component="title">一、年度关键词</div>
        <div data-d-block data-d-component="text"><p>关键词是「重拾」与公式 <span data-d-component="math"><span class="katex"><span class="katex-html">a2+b2</span><annotation encoding="application/x-tex">a^2+b^2=c^2</annotation></span></span>。</p></div>
        <div data-d-block data-d-component="text"><ul><li>小说 60 本</li><li>非虚构 94 本</li></ul></div>
        <div data-d-block data-d-component="text">
          <div data-code-block="true" data-markdown-copy-text="def read_books():&#10;    return 154">
            <div data-code-block-source="true">
              <div class="cm-editor"><div class="cm-content" contenteditable="true" data-language="python"><div class="cm-line">def read_books():</div><div class="cm-line">    return 154</div></div></div>
            </div>
            <div data-code-block-preview="true"><span class="katex"><annotation encoding="application/x-tex">x</annotation></span></div>
          </div>
        </div>
        <div data-d-block data-d-component="math"><span class="katex-display"><span class="katex"><annotation encoding="application/x-tex">E = mc^2</annotation></span></span></div>
        <div data-d-block data-d-component="text"><p>补充：<span role="math" data-math-source="\\alpha + \\beta" data-client-katex-layout="true"><span class="katex">α+β</span></span> 以及独立公式：</p></div>
        <div data-d-block data-d-component="math"><span role="math" data-math-source="x^2 + y^2" data-math-display="true" data-client-katex-layout="true"><span class="katex">x²+y²</span></span></div>
        <div data-d-block data-d-component="text"><button data-testid="copy-turn-action-button">Copy</button><p>结尾：<em>重拾阅读乐趣</em>。</p></div>
      </div>
    </div>
  </div>
  <div data-turn-key="tk-2" data-chatgpt-selection-conversation-id="conv-new-1" data-chatgpt-search-message-ids="u-2 a-2" data-talvt-turn-state="complete">
    <div data-content-search-unit-key="fallback-turn-1:0:user" data-chatgpt-search-unit-key="fallback-turn-1:0:user">
      <h4 class="sr-only" data-conversation-role="user">You said:</h4>
      <div data-user-message-bubble="true"><div>把对比做成表格。</div></div>
    </div>
    <div data-content-search-unit-key="fallback-turn-1:1:assistant" data-chatgpt-search-unit-key="fallback-turn-1:1:assistant">
      <h4 class="sr-only" data-conversation-role="assistant">ChatGPT said:</h4>
      <div data-markdown-text-style="assistant-message">
        <div data-d-block data-d-component="text">
          <table><thead><tr><th>年份</th><th>本数</th></tr></thead><tbody><tr><td>2026</td><td>154</td></tr></tbody></table>
        </div>
        <div data-d-block data-d-component="text"><blockquote><p>阅读是重拾。</p></blockquote></div>
      </div>
    </div>
  </div>
</main>
</div>
</body></html>`;

export const GEMINI_HTML = `<!doctype html><html><head><title>Gemini</title><style>
  /* 模拟真实 Gemini 的居中正文栏与右对齐用户气泡 */
  body { margin: 0; font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; font-size: 15px; line-height: 1.6; }
  .conversation { max-width: 780px; margin: 0 auto; padding: 24px 0 120px; }
  user-query { display: block; padding: 12px 0 12px 180px; text-align: right; }
  user-query .query-text { display: inline-block; text-align: left; background: #f3f4f6; border-radius: 14px; padding: 10px 14px; }
  model-response { display: block; }
  code-block { display: block; border: 1px solid #e5e7eb; border-radius: 10px; margin: 10px 0; overflow: hidden; }
  code-block .header-formatted { display: flex; justify-content: space-between; padding: 6px 10px; background: #f9fafb; font-size: 12px; }
  pre { background: #f3f4f6; padding: 10px 12px; margin: 0; overflow: auto; }
  table { border-collapse: collapse; }
  th, td { border: 1px solid #d1d5db; padding: 4px 8px; }
  .response-footer { display: flex; gap: 8px; padding-top: 8px; }
</style></head><body>
<div class="conversation">
  <user-query>
    <div class="query-content"><div class="query-text"><p>帮我总结要点</p></div></div>
  </user-query>
  <model-response>
    <div class="response-container">
      <div class="response-container-header"><span class="conversation-title">Gemini 测试会话</span></div>
      <div class="response-container-content">
        <div class="markdown markdown-main-panel">
          <message-content>
            <div class="markdown">
              <p>要点一：<strong>阅读即筛选</strong>。</p>
              <ul><li>先勾选</li><li>再导出</li></ul>
              <code-block>
                <div class="code-block-decoration header-formatted"><span>python</span><button>Copy code</button></div>
                <div class="formatted-code-block-internal-container">
                  <div class="animated-opacity"><pre><code>def distill(text):
    return text.strip()</code></pre></div>
                </div>
              </code-block>
              <table><thead><tr><th>项</th><th>值</th></tr></thead><tbody><tr><td>a</td><td>1</td></tr></tbody></table>
            </div>
          </message-content>
        </div>
        <div class="response-footer"><button>Share</button><button>Copy</button></div>
      </div>
    </div>
  </model-response>
</div>
</body></html>`;

export const GEMINI_CONV_2_HTML = `<!doctype html><html><head><title>Gemini</title></head><body>
<div class="conversation">
  <user-query>
    <div class="query-content"><div class="query-text"><p>第二个 Gemini 会话的问题</p></div></div>
  </user-query>
  <model-response>
    <div class="response-container">
      <div class="response-container-content">
        <div class="markdown markdown-main-panel">
          <message-content>
            <div class="markdown"><p>第二个 Gemini 会话的回答。</p></div>
          </message-content>
        </div>
      </div>
    </div>
  </model-response>
</div>
</body></html>`;

/** 从完整 HTML 文档中取出 <body> 内部 HTML（SPA 切换会话时替换页面内容用） */
export function extractBody(html: string): string {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  return match ? match[1] : html;
}

/** 从完整 HTML 文档中取出 <title> 文本 */
export function extractTitle(html: string): string {
  const match = html.match(/<title>([\s\S]*?)<\/title>/i);
  return match ? match[1] : '';
}
