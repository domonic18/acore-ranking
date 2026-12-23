import type { NextFunction, Request, Response } from 'express';
import { shouldRedirectTopLevel, topLevelRedirect } from '../../../src/middleware/top-level-redirect';
import { env } from '../../../src/config/env';

describe('shouldRedirectTopLevel', () => {
  it.each([
    ['地址栏直达首页（无 Sec-Fetch-Dest，curl / 老浏览器 / 爬虫同形）', 'GET', '/', undefined],
    ['地址栏直达任意前端路由', 'GET', '/ranking', undefined],
    ['浏览器顶层导航首页', 'GET', '/', 'document'],
    ['浏览器顶层导航任意前端路由', 'HEAD', '/character/abc', 'document'],
  ])('%s → 跳转', (_label, method, path, secFetchDest) => {
    expect(shouldRedirectTopLevel({ method, path, secFetchDest })).toBe(true);
  });

  it.each([
    ['门户 iframe 嵌入', 'GET', '/online', 'iframe'],
    ['脚本资源', 'GET', '/assets/index-AbCdEfG8.js', 'script'],
    ['样式资源', 'GET', '/assets/index-AbCdEfG8.css', 'style'],
    ['图片资源', 'GET', '/assets/icons/hd5.png', 'image'],
    ['字体资源', 'GET', '/assets/fonts/a.woff2', 'font'],
    ['fetch / XHR', 'GET', '/api/health', 'empty'],
    ['接口（无头客户端）', 'GET', '/api/online', undefined],
    ['接口子路径', 'GET', '/api/ranking/top', undefined],
    ['非幂等请求', 'POST', '/', undefined],
    ['删除请求', 'DELETE', '/ranking', undefined],
  ])('%s → 放行', (_label, method, path, secFetchDest) => {
    expect(shouldRedirectTopLevel({ method, path, secFetchDest })).toBe(false);
  });
});

function makeReq(method: string, path: string, secFetchDest?: string): Request {
  return {
    method,
    path,
    headers: secFetchDest === undefined ? {} : { 'sec-fetch-dest': secFetchDest },
  } as unknown as Request;
}

describe('topLevelRedirect 中间件', () => {
  function makeRes() {
    const res = {
      statusCode: 200,
      location: undefined as string | undefined,
      cacheControl: undefined as string | undefined,
      set(key: string, value: string) {
        if (key.toLowerCase() === 'cache-control') this.cacheControl = value;
        return this;
      },
      redirect(status: number, url: string) {
        this.statusCode = status;
        this.location = url;
        return this;
      },
    };
    return res;
  }

  function run(method: string, path: string, secFetchDest?: string) {
    const res = makeRes();
    const next = jest.fn() as jest.MockedFunction<NextFunction>;
    topLevelRedirect(makeReq(method, path, secFetchDest), res as unknown as Response, next);
    return { res, next };
  }

  it('配置了跳转地址：顶层导航 302 到目标 + no-store，不调 next', () => {
    const { res, next } = run('GET', '/');
    expect(res.statusCode).toBe(302);
    expect(res.location).toBe(env.TOP_LEVEL_REDIRECT_URL);
    expect(res.cacheControl).toBe('no-store');
    expect(next).not.toHaveBeenCalled();
  });

  it('配置了跳转地址：iframe 导航放行', () => {
    const { res, next } = run('GET', '/online', 'iframe');
    expect(res.statusCode).toBe(200);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('跳转地址为空串 = 关闭：顶层导航也放行', () => {
    const replaced = jest.replaceProperty(env, 'TOP_LEVEL_REDIRECT_URL', '');
    try {
      const { res, next } = run('GET', '/');
      expect(res.statusCode).toBe(200);
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      replaced.restore();
    }
  });
});
