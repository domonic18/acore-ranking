/**
 * 页面访问埋点（服务流量导出契约 v1 的客户端）：路由变化时同源 POST 一次，
 * 服务端剔除爬虫、按小时聚合到 Redis，供 acore-portal 统计看板定时拉取。
 * 失败静默——统计绝不阻塞页面，也不进错误边界。
 */

const BEACON_URL = '/api/internal/traffic/beacon';

/** 不计入的路径：`/` 只是重定向到 `/ranking`，从未真正渲染页面 */
const EXCLUDED_PATHS = new Set(['/']);

export function shouldTrackPage(pathname: string): boolean {
  // navigator.webdriver = 默认 headless 自动化浏览器（爬虫渲染 SPA）
  if (typeof navigator !== 'undefined' && navigator.webdriver) return false;
  return !EXCLUDED_PATHS.has(pathname);
}

export function sendPageBeacon(path: string): void {
  // keepalive：页面刚跳走（路由切换后立刻关页）时请求仍能发出
  void fetch(BEACON_URL, {
    method: 'POST',
    keepalive: true,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'page', path }),
  }).catch(() => undefined);
}
