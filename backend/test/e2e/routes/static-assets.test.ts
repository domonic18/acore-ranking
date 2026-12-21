import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import express from 'express';
import type { AddressInfo } from 'net';
import { compressionMiddleware, restoreBrowserAcceptEncoding } from '../../../src/middleware/compression';
import { setAssetCacheHeaders } from '../../../src/middleware/static-cache';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 超过 compression 默认 1 KB 阈值才会压缩
const JS_BODY = 'const quality = 1;\n'.repeat(200);

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

// 不走 supertest：它会自带 Accept-Encoding 并自动解压，这里要精确控制请求头并检查原始字节
function get(port: number, route: string, headers: Record<string, string>): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, path: route, method: 'GET', headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

describe('静态资源缓存头 + 压缩（与 createApp 相同的挂载方式）', () => {
  let server: http.Server;
  let port: number;
  let publicDir: string;

  beforeAll((done) => {
    publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-public-'));
    fs.mkdirSync(path.join(publicDir, 'assets', 'icons'), { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'assets', 'index-AbCdEfG8.js'), JS_BODY);
    fs.writeFileSync(path.join(publicDir, 'assets', 'icons', 'hd5.png'), 'not-a-real-png');

    const app = express();
    app.use(restoreBrowserAcceptEncoding);
    app.use(compressionMiddleware);
    app.use('/assets', express.static(path.join(publicDir, 'assets'), { setHeaders: setAssetCacheHeaders }));
    app.use(express.static(publicDir));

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

  it('当请求带哈希产物且网关把 Accept-Encoding 改写为 identity 时应返回一年 immutable 头与 gzip', async () => {
    const res = await get(port, '/assets/index-AbCdEfG8.js', {
      'user-agent': BROWSER_UA,
      'accept-encoding': 'identity',
    });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(res.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(res.body).toString()).toBe(JS_BODY);
  });

  it('当请求无哈希文件时应保持 max-age=0 协商缓存且 If-None-Match 回 304', async () => {
    const res = await get(port, '/assets/icons/hd5.png', {
      'user-agent': BROWSER_UA,
      'accept-encoding': 'identity',
    });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=0');
    expect(res.headers['content-encoding']).toBeUndefined();
    const etag = res.headers.etag;
    expect(etag).toBeTruthy();

    const revalidated = await get(port, '/assets/icons/hd5.png', {
      'user-agent': BROWSER_UA,
      'accept-encoding': 'identity',
      'if-none-match': etag as string,
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.body.length).toBe(0);
  });

  it('当脚本类客户端未声明支持压缩时应返回明文原文', async () => {
    const res = await get(port, '/assets/index-AbCdEfG8.js', { 'user-agent': 'curl/8.7.1' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).toBe(JS_BODY);
  });
});
