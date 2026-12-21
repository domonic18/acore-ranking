import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

import { sendPageBeacon, shouldTrackPage } from '@/shared/lib/beacon';

/**
 * 路由变化时上报一次页面访问（挂载点在 router.tsx 的无路径布局层，覆盖全部顶层路由）。
 * 同一路径不重复；查询串变化（页内 Tab）不算新页面。
 */
export function PageBeacon() {
  const { pathname } = useLocation();
  const lastPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastPathRef.current === pathname || !shouldTrackPage(pathname)) return;
    lastPathRef.current = pathname;
    sendPageBeacon(pathname);
  }, [pathname]);

  return null;
}
