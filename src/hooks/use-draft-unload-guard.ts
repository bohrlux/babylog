import { useEffect } from 'react';

/** 编辑抽屉打开期间提示刷新风险；浏览器是否展示提示取决于其用户交互与离页策略。 */
export function useDraftUnloadGuard(open: boolean) {
  useEffect(() => {
    if (!open) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [open]);
}
