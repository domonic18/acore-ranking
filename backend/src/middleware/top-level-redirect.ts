import { Request, Response, NextFunction } from 'express';
import { env } from '../config/env';

export interface TopLevelRedirectInput {
  method: string;
  path: string;
  secFetchDest: string | undefined;
}

/**
 * 顶层访问跳转判定（低调模式）：只拦「浏览器地址栏直接打开页面」这一种请求。
 * 非 GET/HEAD、/api 前缀、以及带 Sec-Fetch-Dest 且不是 document 的请求
 * （门户 iframe 嵌入 / script / style / image / font…）一律放行；
 * 不带该头的请求（curl、老浏览器、爬虫）按顶层导航处理。
 */
export function shouldRedirectTopLevel(input: TopLevelRedirectInput): boolean {
  if (input.method !== 'GET' && input.method !== 'HEAD') return false;
  if (input.path === '/api' || input.path.startsWith('/api/')) return false;
  if (input.secFetchDest !== undefined && input.secFetchDest !== 'document') return false;
  return true;
}

export function topLevelRedirect(req: Request, res: Response, next: NextFunction): void {
  const url = env.TOP_LEVEL_REDIRECT_URL;
  const dest = req.headers['sec-fetch-dest'];
  const hit = url
    ? shouldRedirectTopLevel({
        method: req.method,
        path: req.path,
        secFetchDest: Array.isArray(dest) ? dest[0] : dest,
      })
    : false;
  if (!hit) {
    next();
    return;
  }
  // 302 + no-store：临时跳转，环境变量置空即可关掉，浏览器不得缓存这次跳转
  res.set('Cache-Control', 'no-store').redirect(302, url);
}
