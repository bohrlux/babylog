import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    // 严格锁定纯 Node 环境，不挂载任何浏览器 DOM 模拟环境与组件渲染测试。
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
