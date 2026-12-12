# 前端免登录 UI 视觉自查指南

前端纯 TypeScript 逻辑（codec、工具函数、状态机与可脱离 DOM 的 Store）统一在根目录 `tests/` 维护常驻 Vitest 单测并通过 `pnpm test:web` 运行（规范见 [testing-guide.md](testing-guide.md)）；本文件专职说明**开发期免登录 UI 视觉预览与无头截屏自查（`pnpm verify:ui`）**。编辑完代码后请先执行 `pnpm format`，再按 `AGENTS.md` 任务分流矩阵运行对应检查或完整 `pnpm verify`（按快失败顺序依次执行 `lint -> check -> test -> build:web`）。

## 免登录隔离 UI 组件视觉预览（`pnpm verify:ui`）

仅在**新建完整页面**或**大幅调整布局、留白、字号与主题配色**时按需执行（日常文案修正或局部小改跳过即可）。无需启动 Go 后端或登录：在 `$TMPDIR` 中写入 `preview.tsx`，通过内置运行器 `pnpm verify:ui`（[scripts/run-ui-preview.mjs](../scripts/run-ui-preview.mjs)）即可经由 Vite 虚拟模块 `/src/__temp_preview__.tsx` 复用工作区 `@/` 别名与 Tailwind v4，自动探测本机 Chrome/Chromium 批量输出移动/桌面亮暗态 4 张截图并在退出前关闭服务：

```bash
set -euo pipefail
TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/babylog-ui-preview.XXXXXX")
echo "TMP_DIR=$TMP_DIR"

cat <<'EOF' > "$TMP_DIR/preview.tsx"
import '@fontsource-variable/geist';
import '@/styles/globals.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// 替换为待核验的纯展示组件与 Mock 数据
import { Checkbox } from '@/components/ui/checkbox';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="min-h-svh bg-background p-6 text-foreground">
      <Checkbox checked />
    </div>
  </StrictMode>,
);
EOF

pnpm verify:ui "$TMP_DIR/preview.tsx" --out "$TMP_DIR"
# 截屏命令内不设 EXIT trap，确保读图工具审视完 $TMP_DIR/*.png 后再显式清理：
# rm -rf "$TMP_DIR"
```

常用参数：
- `--out <dir>`：批量输出 `mobile-light.png`、`mobile-dark.png`、`desktop-light.png`、`desktop-dark.png` 到临时目录（内置处理 `?theme=dark` 类名写入、macOS `390px` 窄屏容器及 Base UI `Drawer`/`Dialog`/`AlertDialog` Portal 限宽，自动探测横向溢出、长页滚动后 `position: sticky` 吸顶脱离，并捕获 Vite 转换错误与页面运行时异常返回非零退出码）；省略 `--out` 与 `--dump-dom` 时仅启动服务并打印 `PREVIEW_URL` 供交互调试。
- `--dump-dom`：输出无头渲染后的 DOM 到 stdout（默认单视口 `mobile-light`），便于直接断言 `data-starting-style` / `data-open` 等交互过渡属性。
- `--views mobile-light,desktop-dark`：按需筛选视口；`--budget 3500`：调高虚拟时钟预算；`--no-animations`：禁用过渡与动画以定格终态配色；`--fail-on-overflow`：任一视口检出横向溢出时返回非零退出码；`--fail-on-sticky`：长页滚动探针检出 `sticky` 元素脱离视口时返回非零退出码。

核验要点（截图留在 `$TMPDIR`，用读图工具审视后随 `trap` 或 `rm -rf` 一并清理）：
- 重点核对：390px 窄屏是否出现关键提醒截断、磁贴数值异常折行或横向溢出（`scrollWidth > clientWidth`）、卡片内容是否贴边（无水平内边距）或留白过大、同层级字号是否统一、相邻语义色（如成功/信息/提醒）区分度、暗色可读性，以及涉及侧边栏改动时的**桌面折叠态（图标态）与展开态**视觉；整页较长时，除全页图外对新增顶部摘要/卡片区块单独截一帧近景，或用 `getComputedStyle` 校验 `[data-slot="card-content"]` 实际水平留白 > 0（除非父 `[data-slot="card"]` 显式提供水平留白）。
- **无头截屏常见陷阱（避免误判为功能缺陷）**：
  1. **Base UI 进场过渡帧（`data-starting-style`）**：用 JS 自动点击打开 `Popover` / `Dialog` 后立即截屏时，默认预算可能停留在 `data-starting-style`（`opacity: 0`）首帧导致浮层看似空白；将触发延迟设小（如 `10ms`）并传 `--budget 4000` 即可截到完全显现的浮层。
  2. **Recharts 默认入场动画**：`<Line>` / `<Area>` 开启默认入场动画时，无头截屏可能只绘出散点而未完成折线描边；业务曲线或预览核验时显式设置 `isAnimationActive={false}`，既避免切换 Tab 闪烁也确保截屏稳定。
  3. **侧边栏折叠态存储键**：本仓桌面侧边栏展开状态持久化在 `localStorage` 的 `babylog_sidebar_open`（非 shadcn 默认 Cookie）；核验折叠态（图标态）须在渲染前显式写入 `localStorage.setItem('babylog_sidebar_open', 'false')`。
  4. **虚拟时钟下的交互断言与 `data-slot` 选择器**：`--dump-dom --virtual-time-budget` 会快进 JS 定时器而不按虚拟时间推进 CSS 过渡帧——交互回归断言应检查 Zustand 状态及 Base UI 的 `data-open`/`data-closed`/`data-ending-style` 属性，不以 `getComputedStyle().opacity` 或退场 `transitionend` 卸载作为判据；截屏验证点击后的高亮终态可加 `--no-animations`；本仓 UI 原语统一使用 `data-slot="..."` 属性（如 `data-slot="sidebar-trigger"`、`data-slot="drawer-content"`、`data-slot="dialog-content"`），而非上游 `data-sidebar` 等属性。
- **整页路由 + Mock `fetch` 预览最小骨架**（需要审视含 `AppShell` 与真实路由页的布局时，替换 `preview.tsx` 挂载段即可）：

```tsx
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router';
import { TooltipProvider } from '@/components/ui/tooltip';
import { queryClient } from '@/lib/query-client';
import { routeTree } from '@/routeTree.gen';
import { useAuthStore } from '@/stores/auth';

window.fetch = async (input) => {
  const url = typeof input === 'string' ? input : input.toString();
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'Content-Type': 'application/json' } });
  if (url.startsWith('/api/auth/session')) return json({ user: mockUser });
  if (url === '/api/babies') return json({ babies: mockBabies });
  return json({});
};
useAuthStore.setState({ user: mockUser, initialized: true, restoring: false, restoreFailed: false, restoreError: '' });
const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [routePath] }) });
// 挂载：<QueryClientProvider client={queryClient}><TooltipProvider><RouterProvider router={router} /></TooltipProvider></QueryClientProvider>
```

## 约束提醒

- 始终在 `finally` 或信号处理中关闭 Vite server，并在退出前清理系统临时目录中的所有脚本与截图。
- 不将具体预览入口脚本、截图或 Mock 页面写入仓库、`.gitignore` 目录或 CI（仅保留通用运行器 `pnpm verify:ui`）。
