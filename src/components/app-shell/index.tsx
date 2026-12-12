import { useRouterState } from '@tanstack/react-router';
import {
  type ComponentType,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import { AdminHeader } from '@/components/app-shell/admin-header';
import { AppSidebar } from '@/components/app-shell/app-sidebar';
import { MobileTabBar } from '@/components/app-shell/mobile-tabbar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { useActiveBabyId } from '@/lib/baby';
import { isEditableTarget } from '@/lib/commands';
import { openContextualCreate } from '@/navigation/menu';
import { type GlobalOverlayId, hasActiveOverlay, useOverlayStore } from '@/stores/overlays';

interface OverlayComponentProps {
  readonly open: boolean;
  readonly onOpenChangeComplete?: (open: boolean) => void;
}

const loadQuickRecordDrawer = () =>
  import('@/components/quick-record-drawer').then((m) => ({ default: m.QuickRecordDrawer }));
const loadBatchRecordDrawer = () =>
  import('@/components/batch-record/batch-record-drawer').then((m) => ({ default: m.BatchRecordDrawer }));
const loadGrowthRecordDrawer = () =>
  import('@/components/growth/growth-record-drawer').then((m) => ({ default: m.GrowthRecordDrawer }));
const loadExportExcelDrawer = () =>
  import('@/components/insights/export-excel-drawer').then((m) => ({ default: m.ExportExcelDrawer }));
const loadAddBabyDialog = () => import('@/components/baby/add-baby-dialog').then((m) => ({ default: m.AddBabyDialog }));
const loadCommandPalette = () =>
  import('@/components/app-shell/command-palette').then((m) => ({ default: m.CommandPalette }));

const LazyQuickRecordDrawer = lazy(loadQuickRecordDrawer);
const LazyBatchRecordDrawer = lazy(loadBatchRecordDrawer);
const LazyGrowthRecordDrawer = lazy(loadGrowthRecordDrawer);
const LazyExportExcelDrawer = lazy(loadExportExcelDrawer);
const LazyAddBabyDialog = lazy(loadAddBabyDialog);
const LazyCommandPalette = lazy(loadCommandPalette);

/**
 * 位于 Suspense 边界内的进场桥接层：
 * 1. 懒加载组件首次挂载先以 `open={false}` 提交，再在同步 `useLayoutEffect` 中翻转为 `open={true}`，
 *    使 Base UI `useTransitionStatus` 经历 `starting` 阶段并完整播放滑入/淡入过渡动画；
 * 2. 若未预取的 chunk 到达前用户已取消打开（`active === false`），挂载后立即通知外层卸载，防止滞留。
 */
function MountedOverlayBridge({
  active,
  component: Component,
  onCancelBeforeEnter,
  onOpenChangeComplete,
}: {
  readonly active: boolean;
  readonly component: ComponentType<OverlayComponentProps>;
  readonly onCancelBeforeEnter: () => void;
  readonly onOpenChangeComplete: (open: boolean) => void;
}) {
  const [entered, setEntered] = useState(false);

  useLayoutEffect(() => {
    if (entered) return;
    if (!active) {
      onCancelBeforeEnter();
      return;
    }
    setEntered(true);
  }, [active, entered, onCancelBeforeEnter]);

  return <Component open={active && entered} onOpenChangeComplete={onOpenChangeComplete} />;
}

/**
 * 全局浮层按需挂载槽位：
 * 关闭态零内部挂载、零 Query 订阅与零 DOM 开销；打开时挂载懒加载组件并经进场桥接层触发过渡动画，
 * 退场动画完全结束后卸载；同时通过空闲预取保障高频抽屉（快记/批量补录）首次点击即开无等待。
 */
function LazyOverlaySlot({
  id,
  component: Component,
}: {
  readonly id: GlobalOverlayId;
  readonly component: ComponentType<OverlayComponentProps>;
}) {
  const active = useOverlayStore((state) => state.active === id);
  const [mounted, setMounted] = useState(active);

  if (active && !mounted) {
    setMounted(true);
  }

  const handleCancelBeforeEnter = useCallback(() => {
    if (useOverlayStore.getState().active !== id) {
      setMounted(false);
    }
  }, [id]);

  const handleOpenChangeComplete = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen && useOverlayStore.getState().active !== id) {
        setMounted(false);
      }
    },
    [id],
  );

  if (!mounted) return null;

  return (
    <Suspense fallback={null}>
      <MountedOverlayBridge
        active={active}
        component={Component}
        onCancelBeforeEnter={handleCancelBeforeEnter}
        onOpenChangeComplete={handleOpenChangeComplete}
      />
    </Suspense>
  );
}

/** 常驻全局快捷键监听（⌘K/Ctrl+K 命令面板与非输入态单键 N 快速记一笔），与 CommandPalette 弹窗体解耦。 */
function GlobalOverlayShortcuts() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const activeBabyId = useActiveBabyId();
  const toggleCommandPalette = useOverlayStore((state) => state.toggleCommandPalette);

  useEffect(() => {
    function handleGlobalKeyDown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing) return;
      const key = event.key.toLowerCase();
      const mod = event.metaKey || event.ctrlKey;

      if (mod && key === 'k') {
        const isPaletteOpen = useOverlayStore.getState().active === 'command-palette';
        if (!isPaletteOpen && hasActiveOverlay()) return;
        event.preventDefault();
        toggleCommandPalette();
        return;
      }

      if (!mod && !event.altKey && !event.shiftKey && key === 'n') {
        if (activeBabyId === null || isEditableTarget(event.target) || hasActiveOverlay()) return;
        event.preventDefault();
        openContextualCreate(pathname);
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [pathname, activeBabyId, toggleCommandPalette]);

  // 首屏稳定后在浏览器空闲期预取高频录入抽屉 chunk（快记与批量补录），兼顾首屏包体与首次点开即时感。
  useEffect(() => {
    if (activeBabyId === null) return;
    const prefetch = () => {
      void loadQuickRecordDrawer();
      void loadBatchRecordDrawer();
    };
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(prefetch, { timeout: 2500 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(prefetch, 1500);
    return () => window.clearTimeout(timer);
  }, [activeBabyId]);

  return null;
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SidebarProvider>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        跳至主要内容
      </a>

      <AppSidebar />

      <SidebarInset>
        <AdminHeader />
        <div
          id="main-content"
          className="@container/main mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 pt-5 pb-[calc(env(safe-area-inset-bottom)+6rem)] md:gap-6 md:px-6 md:py-6"
        >
          {children}
        </div>
      </SidebarInset>

      <MobileTabBar />
      <GlobalOverlayShortcuts />
      <LazyOverlaySlot id="command-palette" component={LazyCommandPalette} />
      <LazyOverlaySlot id="add-baby" component={LazyAddBabyDialog} />
      <LazyOverlaySlot id="quick-record" component={LazyQuickRecordDrawer} />
      <LazyOverlaySlot id="batch-record" component={LazyBatchRecordDrawer} />
      <LazyOverlaySlot id="growth-record" component={LazyGrowthRecordDrawer} />
      <LazyOverlaySlot id="export" component={LazyExportExcelDrawer} />
    </SidebarProvider>
  );
}
