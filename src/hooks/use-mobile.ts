import { useSyncExternalStore } from 'react';

const MOBILE_BREAKPOINT = 768;
const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

let sharedMql: MediaQueryList | null = null;

function getSharedMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined') return null;
  if (!sharedMql) {
    sharedMql = window.matchMedia(MOBILE_MEDIA_QUERY);
  }
  return sharedMql;
}

function subscribeMobileMedia(listener: () => void): () => void {
  const mql = getSharedMediaQuery();
  if (!mql) return () => undefined;
  mql.addEventListener('change', listener);
  return () => mql.removeEventListener('change', listener);
}

function getMobileSnapshot(): boolean {
  return getSharedMediaQuery()?.matches ?? false;
}

function getServerMobileSnapshot(): boolean {
  return false;
}

/** 响应式移动端断点判断 Hook（768px，与 Tailwind md: 断点对齐；全站共享单一 matchMedia 订阅避免重复监听）。 */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribeMobileMedia, getMobileSnapshot, getServerMobileSnapshot);
}
