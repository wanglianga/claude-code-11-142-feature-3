import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    // jsdom 应用级测试含 IndexedDB 异步落盘与定时器推进，受限容器内启动较慢
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
