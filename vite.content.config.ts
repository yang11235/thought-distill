import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/**
 * 构建 1/2：内容脚本（单文件 IIFE，不产生额外 chunk / 外部网络请求）。
 * 产物：
 *   dist/content.js   —— 内容脚本逻辑（含 turndown）
 *   dist/content.css  —— 宿主页面样式，由 manifest.content_scripts.css 注入
 *                        （走浏览器原生注入通道，不受站点 CSP 的 style-src 限制）
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome110',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: fileURLToPath(new URL('./src/content/index.ts', import.meta.url)),
      output: {
        format: 'iife',
        name: 'ThoughtDistillContent',
        entryFileNames: 'content.js',
        inlineDynamicImports: true,
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? '';
          return name.endsWith('.css') ? 'content.css' : 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
});
