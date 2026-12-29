import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = fileURLToPath(new URL('.', import.meta.url));

/**
 * 构建 2/2：popup 页面 + 静态资源（manifest.json / icons）。
 * 产物：dist/popup/index.html、dist/manifest.json、dist/icons/*.png
 * 注意：emptyOutDir 必须为 false，避免清掉构建 1 产出的 dist/content.js。
 */
export default defineConfig({
  root: 'src',
  base: './',
  publicDir: `${rootDir}public`,
  build: {
    outDir: `${rootDir}dist`,
    emptyOutDir: false,
    target: 'chrome110',
    minify: 'esbuild',
    sourcemap: false,
    rollupOptions: {
      input: fileURLToPath(new URL('./src/popup/index.html', import.meta.url)),
    },
  },
});
