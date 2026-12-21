import crypto from 'crypto';
import express, { type Application } from 'express';
import request from 'supertest';

const VALID_TOKEN = 'acrk_traffic_routes_test_token';
const TOKEN_HASH = crypto.createHash('sha256').update(VALID_TOKEN, 'utf8').digest('hex');

jest.mock('../../../src/config/env', () => {
  const actual = jest.requireActual('../../../src/config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      TRAFFIC_EXPORT_TOKEN_SHA256: TOKEN_HASH,
    },
  };
});

jest.mock('../../../src/services/traffic.service', () => ({
  ...jest.requireActual('../../../src/services/traffic.service'),
  recordPageView: jest.fn(),
  exportTraffic: jest.fn(),
}));

import { env } from '../../../src/config/env';
import { errorHandler } from '../../../src/middleware/error-handler';
import trafficRoutes from '../../../src/routes/traffic.routes';
import {
  TRAFFIC_EXPORT_MAX_SPAN_MS,
  TrafficError,
  exportTraffic,
  recordPageView,
} from '../../../src/services/traffic.service';

const recordMock = recordPageView as jest.Mock;
const exportMock = exportTraffic as jest.Mock;

const FROM = new Date('2026-12-20T08:00:00Z');
const TO = new Date('2026-12-20T09:00:00Z');

const PAYLOAD = {
  version: 1,
  service: 'acore-ranking',
  generatedAt: '2026-12-20T09:05:00.000Z',
  range: { from: FROM.toISOString(), to: TO.toISOString() },
  hours: [],
  days: [],
  business: {
    hours: [
      {
        hour: FROM.toISOString(),
        partial: false,
        pv: 3,
        pages: [{ page: '/ranking', pv: 2 }, { page: '/character/arthas', pv: 1 }],
        features: [{ feature: 'ranking', pv: 2 }, { feature: 'character', pv: 1 }],
        terms: [],
      },
    ],
    days: [{ day: '2026-12-20', pv: 3, uv: 2 }],
  },
};

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use('/api/internal/traffic', trafficRoutes);
  app.use(errorHandler);
  return app;
}

function getExport(app: Application, options: { token?: string | null; from?: string | null; to?: string } = {}) {
  let req = request(app).get('/api/internal/traffic');
  const from = options.from ?? FROM.toISOString();
  const to = options.to ?? TO.toISOString();
  if (options.from !== null) req = req.query({ from, to });
  if (options.token !== null) req = req.set('Authorization', `Bearer ${options.token ?? VALID_TOKEN}`);
  return req;
}

function postBeacon(app: Application, body: unknown, headers: Record<string, string> = {}) {
  return request(app).post('/api/internal/traffic/beacon').set(headers).send(body as object);
}

describe('/api/internal/traffic(服务流量导出契约 v1)', () => {
  let app: Application;

  beforeEach(() => {
    app = buildApp();
    recordMock.mockReset();
    recordMock.mockResolvedValue(true);
    exportMock.mockReset();
    exportMock.mockResolvedValue(PAYLOAD);
  });

  describe('开关', () => {
    it('当未配置令牌哈希时埋点与导出都应 404', async () => {
      (env as Record<string, unknown>).TRAFFIC_EXPORT_TOKEN_SHA256 = '';
      try {
        const beacon = await postBeacon(app, { type: 'page', path: '/ranking' });
        expect(beacon.status).toBe(404);
        const exported = await getExport(app);
        expect(exported.status).toBe(404);
        expect(recordMock).not.toHaveBeenCalled();
        expect(exportMock).not.toHaveBeenCalled();
      } finally {
        (env as Record<string, unknown>).TRAFFIC_EXPORT_TOKEN_SHA256 = TOKEN_HASH;
      }
    });
  });

  describe('GET /(导出)', () => {
    it('当缺少令牌或令牌错误时应 401、no-store 且不回显令牌', async () => {
      const missing = await getExport(app, { token: null });
      expect(missing.status).toBe(401);
      expect(missing.headers['cache-control']).toBe('no-store');

      const wrong = await getExport(app, { token: 'acrk_traffic_wrong_token' });
      expect(wrong.status).toBe(401);
      expect(JSON.stringify(wrong.body)).not.toContain('acrk_traffic_wrong');
      expect(exportMock).not.toHaveBeenCalled();
    });

    it('当令牌正确时应按 from/to 调用导出并原样返回载荷', async () => {
      const res = await getExport(app);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['content-type']).toContain('application/json');
      expect(exportMock).toHaveBeenCalledWith({ from: FROM, to: TO });
      expect(res.body).toEqual(PAYLOAD);
    });

    it('当 from/to 缺失或不是 ISO 8601 时应 400', async () => {
      expect((await getExport(app, { from: null })).status).toBe(400);
      expect((await getExport(app, { from: 'yesterday' })).status).toBe(400);
      expect(exportMock).not.toHaveBeenCalled();
    });

    it('当 from 不早于 to 时应 400', async () => {
      expect((await getExport(app, { from: TO.toISOString(), to: FROM.toISOString() })).status).toBe(400);
      expect((await getExport(app, { from: TO.toISOString(), to: TO.toISOString() })).status).toBe(400);
      expect(exportMock).not.toHaveBeenCalled();
    });

    it('当跨度超过 7 天时应 422 且不调用导出', async () => {
      const res = await getExport(app, {
        from: new Date(TO.getTime() - TRAFFIC_EXPORT_MAX_SPAN_MS - 1).toISOString(),
      });
      expect(res.status).toBe(422);
      expect(exportMock).not.toHaveBeenCalled();
    });

    it('当恰好 7 天时应放行', async () => {
      const res = await getExport(app, {
        from: new Date(TO.getTime() - TRAFFIC_EXPORT_MAX_SPAN_MS).toISOString(),
      });
      expect(res.status).toBe(200);
    });

    it('当 Redis 不可用(503)时应落成 {success:false} 且保留状态码', async () => {
      exportMock.mockRejectedValue(new TrafficError('traffic store unavailable', 503));
      const res = await getExport(app);
      expect(res.status).toBe(503);
      expect(res.body.success).toBe(false);
    });
  });

  describe('POST /beacon(埋点)', () => {
    it('当载荷合法时应 204、no-store 并按路径与来源 IP 记录', async () => {
      const res = await postBeacon(app, { type: 'page', path: '/character/Arthas' });
      expect(res.status).toBe(204);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(recordMock).toHaveBeenCalledWith({
        path: '/character/Arthas',
        ip: expect.stringMatching(/127\.0\.0\.1/),
      });
    });

    it.each<[string, unknown]>([
      ['空对象', {}],
      ['空路径', { type: 'page', path: '' }],
      ['路径超长', { type: 'page', path: 'x'.repeat(513) }],
      ['非 page 类型', { type: 'search', q: '霜之哀伤' }],
    ])('当载荷非法(%s)时应 400 且不记录', async (_label, body) => {
      const res = await postBeacon(app, body);
      expect(res.status).toBe(400);
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('当 UA 是爬虫时应 204 但不记录', async () => {
      const res = await postBeacon(app, { type: 'page', path: '/ranking' }, { 'User-Agent': 'Googlebot/2.1' });
      expect(res.status).toBe(204);
      expect(recordMock).not.toHaveBeenCalled();
    });

    it('当记录失败时应仍 204(统计不阻塞页面)', async () => {
      recordMock.mockRejectedValue(new Error('redis down'));
      const res = await postBeacon(app, { type: 'page', path: '/ranking' });
      expect(res.status).toBe(204);
    });

    it('当用非 POST 访问 /beacon 时应 405 而非 SPA 兜底', async () => {
      const res = await request(app).get('/api/internal/traffic/beacon').send();
      expect(res.status).toBe(405);
      expect(res.headers['content-type']).toContain('application/json');
    });
  });
});
