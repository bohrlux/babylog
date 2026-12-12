import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { initPwaInstallListener } from './lib/pwa';
import { routeTree } from './routeTree.gen';
import { useAuthStore } from './stores/auth';
import './styles/globals.css';

initPwaInstallListener();
// 在模块启动阶段并行拉起会话恢复，消除等待 RootComponent 挂载后的首屏串行瀑布延迟。
void useAuthStore.getState().restoreSession();

const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Missing #root element');

createRoot(rootElement).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
