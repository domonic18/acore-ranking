import type { Request } from 'express';

import { McpError } from '../../../src/mcp/error';
import { runMcpGate } from '../../../src/mcp/gate';

// jest.mock 工厂被提升到文件顶部执行,不能引用 import / 顶层 const(TDZ):哈希用字面量
const VALID_TOKEN = 'acrk_mcp_unit_test_token';

jest.mock('../../../src/config/env', () => {
  const actual = jest.requireActual('../../../src/config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      MCP_TOKEN_NAME: 'unit-test',
      MCP_TOKEN_SHA256: 'fcfd6f3a9c5c4e869f747905c2a8a43503b0a0b9a68caf96e1d79a5821c6634c',
      MCP_TOKEN_QPS: 2,
      MCP_TOKEN_DAILY_QUOTA: 3,
      MCP_IP_RPM: 5,
      REDIS_CONFIGURED: false,
    },
  };
});

jest.mock('../../../src/mcp/limiter', () => ({
  countWithFallback: jest.fn(),
}));

import { countWithFallback } from '../../../src/mcp/limiter';

const countMock = countWithFallback as jest.Mock;

function makeRequest(overrides: Partial<{
  method: string;
  body: unknown;
  contentType: string | null;
  authorization: string | null;
  ip: string;
}> = {}): Request {
  const headers: Record<string, string> = {};
  if (overrides.contentType !== null) {
    headers['content-type'] = overrides.contentType ?? 'application/json';
  }
  if (overrides.authorization !== null && overrides.authorization !== undefined) {
    headers.authorization = overrides.authorization;
  }
  const req = {
    headers,
    body: overrides.body,
    method: overrides.method ?? 'POST',
    ip: overrides.ip ?? '10.0.0.1',
    socket: { remoteAddress: overrides.ip ?? '10.0.0.1' },
    is: (type: string) => headers['content-type'] === type,
  } as unknown as Request;
  return req;
}

function rpc(method: string, params?: Record<string, unknown>, id: unknown = 1) {
  return { jsonrpc: '2.0', id, method, ...(params ? { params } : {}) };
}

async function expectMcpError(promise: Promise<unknown>, code: string, status: number) {
  await expect(promise).rejects.toMatchObject({ code, status } as McpError);
}

describe('runMcpGate', () => {
  beforeEach(() => {
    countMock.mockReset();
    countMock.mockResolvedValue(1);
  });

  describe('JSON-RPC 形状校验', () => {
    it('当 Content-Type 不是 application/json 时应拒绝', async () => {
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/list'), contentType: 'text/plain' })),
        'INVALID_REQUEST',
        400,
      );
    });

    it('当 jsonrpc 版本或 method 缺失时应拒绝', async () => {
      await expectMcpError(
        runMcpGate(makeRequest({ body: { id: 1, method: 'tools/list' } })),
        'INVALID_REQUEST',
        400,
      );
      await expectMcpError(
        runMcpGate(makeRequest({ body: { jsonrpc: '2.0', id: 1 } })),
        'INVALID_REQUEST',
        400,
      );
      await expectMcpError(
        runMcpGate(makeRequest({ body: [rpc('tools/list')] })),
        'INVALID_REQUEST',
        400,
      );
    });

    it('当 id 类型非法时应拒绝', async () => {
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/list', undefined, { bad: true }) })),
        'INVALID_REQUEST',
        400,
      );
    });
  });

  describe('IP 兜底限速(先于鉴权)', () => {
    it('当单 IP 每分钟请求数超限时应 429 且不进入鉴权', async () => {
      countMock.mockResolvedValue(6);
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/list'), authorization: null })),
        'RATE_LIMITED',
        429,
      );
      expect(countMock).toHaveBeenCalledTimes(1);
    });

    it('当来源在 X-Forwarded-For 时应取首段作为限速键', async () => {
      const req = makeRequest({ body: rpc('tools/list'), authorization: `Bearer ${VALID_TOKEN}` });
      (req.headers as Record<string, string>)['x-forwarded-for'] = '1.2.3.4, 10.0.0.99';
      const gate = await runMcpGate(req);
      expect(gate.clientIp).toBe('1.2.3.4');
      expect(countMock.mock.calls[0][0]).toContain('ip:1.2.3.4:');
    });
  });

  describe('Bearer 鉴权', () => {
    it('当缺少 Authorization 或令牌错误时应 401', async () => {
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/list'), authorization: null })),
        'UNAUTHORIZED',
        401,
      );
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/list'), authorization: 'Bearer wrong' })),
        'UNAUTHORIZED',
        401,
      );
    });

    it('当令牌正确时应放行并带回 tokenName 与 JSON-RPC id', async () => {
      const gate = await runMcpGate(
        makeRequest({ body: rpc('tools/list', undefined, 'req-1'), authorization: `Bearer ${VALID_TOKEN}` }),
      );
      expect(gate.tokenName).toBe('unit-test');
      expect(gate.id).toBe('req-1');
      expect(gate.toolName).toBeNull();
    });
  });

  describe('tools/call 校验与配额', () => {
    const auth = { authorization: `Bearer ${VALID_TOKEN}` };

    it('当 params 缺失 / 工具名缺失 / 工具未知 / arguments 非对象时应拒绝', async () => {
      await expectMcpError(runMcpGate(makeRequest({ body: rpc('tools/call'), ...auth })), 'INVALID_REQUEST', 400);
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/call', {}), ...auth })),
        'INVALID_REQUEST',
        400,
      );
      await expectMcpError(
        runMcpGate(makeRequest({ body: rpc('tools/call', { name: 'no_such_tool' }), ...auth })),
        'NOT_FOUND',
        404,
      );
      await expectMcpError(
        runMcpGate(
          makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: 'x' }), ...auth }),
        ),
        'INVALID_REQUEST',
        400,
      );
    });

    it('当仅查 tools/list 时不应消耗令牌配额', async () => {
      await runMcpGate(makeRequest({ body: rpc('tools/list'), ...auth }));
      expect(countMock).toHaveBeenCalledTimes(1);
    });

    it('当 tools/call 通过时应依次记 IP / QPS / 日配额三次计数', async () => {
      const gate = await runMcpGate(
        makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: { board: 'gold' } }), ...auth }),
      );
      expect(gate.toolName).toBe('get_ranking');
      expect(countMock).toHaveBeenCalledTimes(3);
      expect(countMock.mock.calls[1][0]).toMatch(/^qps:unit-test:\d+$/);
      expect(countMock.mock.calls[2][0]).toMatch(/^day:unit-test:\d{4}-\d{2}-\d{2}$/);
    });

    it('当令牌 QPS 超限时应 429 且不再计日配额', async () => {
      countMock.mockResolvedValueOnce(1).mockResolvedValueOnce(3);
      await expectMcpError(
        runMcpGate(
          makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: { board: 'gold' } }), ...auth }),
        ),
        'RATE_LIMITED',
        429,
      );
      expect(countMock).toHaveBeenCalledTimes(2);
    });

    it('当日配额耗尽时应 429 并附到午夜的 retryAfterSec', async () => {
      countMock.mockResolvedValueOnce(1).mockResolvedValueOnce(1).mockResolvedValueOnce(4);
      let caught: unknown;
      try {
        await runMcpGate(
          makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: { board: 'gold' } }), ...auth }),
        );
      } catch (error) {
        caught = error;
      }
      const err = caught as McpError;
      expect(err.code).toBe('RATE_LIMITED');
      expect(err.retryAfterSec).toBeGreaterThanOrEqual(1);
      expect(err.retryAfterSec).toBeLessThanOrEqual(86_400);
    });

    it('当北京时间日切时应换日配额键', async () => {
      const realNow = Date.now;
      // 2026-12-20 15:59:59 UTC = 北京 23:59:59;一秒后换日
      Date.now = () => Date.UTC(2026, 11, 20, 15, 59, 59);
      await runMcpGate(
        makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: { board: 'gold' } }), ...auth }),
      );
      const firstKey = countMock.mock.calls[2][0] as string;
      Date.now = () => Date.UTC(2026, 11, 20, 16, 0, 0);
      await runMcpGate(
        makeRequest({ body: rpc('tools/call', { name: 'get_ranking', arguments: { board: 'gold' } }), ...auth }),
      );
      Date.now = realNow;
      const secondKey = countMock.mock.calls[5][0] as string;
      expect(firstKey).toMatch(/^day:unit-test:2026-12-20$/);
      expect(secondKey).toMatch(/^day:unit-test:2026-12-21$/);
    });
  });
});
