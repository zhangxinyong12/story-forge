import { externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

// 注意文件名：electron.vite.config（点分隔）——electron-vite 只发现这个名字（electron-vite.config 连字符版会被静默忽略）
const config = {
  main: {
    plugins: [externalizeDepsPlugin()],
    build: { outDir: 'out/main' },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { outDir: 'out/preload' },
  },
  renderer: {
    root: 'src/renderer',
    plugins: [react()],
    build: {
      outDir: 'out/renderer',
      // electron-vite v6 在 post 阶段用 rolldownOptions 覆盖 rollupOptions，多页 input 必须写在 rolldownOptions 下
      rolldownOptions: {
        input: {
          index: 'index.html',
          worker: 'worker.html',
        },
      },
    },
  },
};

export default config;
