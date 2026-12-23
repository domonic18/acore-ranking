import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import express from 'express';
import type { AddressInfo } from 'net';
import { topLevelRedirect } from '../../../src/middleware/top-level-redirect';
import { env } from '../../../src/config/env';

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

// 不走 supertest：要精确控制 Sec-Fetch-Dest 等请求头并读取原始 302（supertest 会自动跟随跳转）
function request(
  port: number,
  method: string,
  route: string,
  headers: Record<string, string> = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: route, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}

const INDEX_HTML = '<!doctype html><title>rank</title>';

describe('顶层访问跳转（与 createApp 相同的挂载方式：跳转在静态与 SPA 兜底之前）', () => {
  let server: http.Server;
  let port: number;
  let publicDir: string;
  const target = env.TOP_LEVEL_REDIRECT_URL;

  beforeAll((done) => {
    publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-public-'));
    fs.mkdirSync(path.join(publicDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'assets', 'index-AbCdEfG8.js'), 'console.log("ok")');
    fs.writeFileSync(path.join(publicDir, 'index.html'), INDEX_HTML);

    const app = express();
    app.use(topLevelRedirect);
    app.use('/assets', express.static(path.join(publicDir, 'assets')));
    app.use(express.static(publicDir));
    app.get('/api/health', (_req, res) => res.json({ success: true }));
    app.get('*', (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));

    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port;
      done();
    });
  });

  afterAll((done) => {
    fs.rmSync(publicDir, { recursive: true, force: true });
    server.close(() => done());
  });

  it('地址栏直达首页（无 Sec-Fetch-Dest）→ 302 到目标 + no-store，不吐 index.html', async () => {
    const res = await request(port, 'GET', '/');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(target);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).not.toContain(INDEX_HTML);
  });

  it('地址栏直达任意前端路由同样 302', async () => {
    const res = await request(port, 'GET', '/ranking');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(target);
  });

  it('门户 iframe 嵌入（Sec-Fetch-Dest: iframe）→ 200 返回 SPA 页面', async () => {
    const res = await request(port, 'GET', '/online', { 'sec-fetch-dest': 'iframe' });
    expect(res.status).toBe(200);
    expect(res.body).toBe(INDEX_HTML);
  });

  it('iframe 页面的脚本资源照常返回', async () => {
    const res = await request(port, 'GET', '/assets/index-AbCdEfG8.js', { 'sec-fetch-dest': 'script' });
    expect(res.status).toBe(200);
    expect(res.body).toBe('console.log("ok")');
  });

  it('/api/* 不被跳转（无头客户端也不跳）', async () => {
    const res = await request(port, 'GET', '/api/health');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ success: true });
  });

  it('非 GET/HEAD 不被跳转', async () => {
    const res = await request(port, 'POST', '/');
    expect(res.status).not.toBe(302);
  });

  it('跳转地址为空串 = 关闭：首页 200 返回 SPA 页面', async () => {
    const replaced = jest.replaceProperty(env, 'TOP_LEVEL_REDIRECT_URL', '');
    try {
      const res = await request(port, 'GET', '/');
      expect(res.status).toBe(200);
      expect(res.body).toBe(INDEX_HTML);
    } finally {
      replaced.restore();
    }
  });
});
