import crypto from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import express, { type Application } from 'express';
import request from 'supertest';

const VALID_TOKEN = 'acrk_mcp_handler_test_token';
const TOKEN_HASH = crypto.createHash('sha256').update(VALID_TOKEN, 'utf8').digest('hex');

jest.mock('../../../src/config/env', () => {
  const actual = jest.requireActual('../../../src/config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      APP_VERSION: 'test',
      MCP_TOKEN_NAME: 'unit-test',
      MCP_TOKEN_SHA256: TOKEN_HASH,
      MCP_TOKEN_QPS: 10,
      MCP_TOKEN_DAILY_QUOTA: 5000,
      MCP_IP_RPM: 120,
      REDIS_CONFIGURED: false,
    },
  };
});

jest.mock('../../../src/mcp/limiter', () => ({ countWithFallback: jest.fn() }));
jest.mock('../../../src/services/online.service');
jest.mock('../../../src/services/ranking.service');
jest.mock('../../../src/services/hardcore.service');
jest.mock('../../../src/services/character.service');
jest.mock('../../../src/services/achievement.service');
jest.mock('../../../src/services/encounter.service');
jest.mock('../../../src/services/auction.service');
jest.mock('../../../src/services/playermap.service');

import { env } from '../../../src/config/env';
import { AuctionService } from '../../../src/services/auction.service';
import { CharacterService } from '../../../src/services/character.service';
import { OnlineService } from '../../../src/services/online.service';
import { RankingService } from '../../../src/services/ranking.service';
import mcpRoutes from '../../../src/routes/mcp.routes';
import { countWithFallback } from '../../../src/mcp/limiter';

const countMock = countWithFallback as jest.Mock;
const { MemoryCounter } = jest.requireActual('../../../src/mcp/limiter') as typeof import('../../../src/mcp/limiter');

const EXPECTED_TOOLS = [
  'get_online_count',
  'list_online_players',
  'get_ranking',
  'list_hardcore_completed',
  'list_hardcore_fail',
  'list_hardcore_incomplete',
  'get_character',
  'list_character_items',
  'list_recent_achievements',
  'list_boss_first_kills',
  'list_auctions',
  'get_server_status',
];

function buildApp(): Application {
  const app = express();
  app.use(express.json());
  app.use('/api/mcp', mcpRoutes);
  return app;
}

type CallOptions = { token?: string | null; method?: 'post' | 'get'; host?: string };

function call(app: Application, body: unknown, options: CallOptions = {}) {
  const method = options.method ?? 'post';
  let req = request(app)[method]('/api/mcp');
  if (method === 'post') {
    // SDK 服务端要求 Accept 同时含 application/json 与 text/event-stream,否则 406
    req = req
      .set('Content-Type', 'application/json')
      .set('Accept', 'application/json, text/event-stream');
  }
  if (options.token !== null) req = req.set('Authorization', `Bearer ${options.token ?? VALID_TOKEN}`);
  if (options.host) req = req.set('Host', options.host);
  return req.send(body as object);
}

const rpc = (method: string, params?: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  id: 1,
  method,
  ...(params ? { params } : {}),
});

const toolCall = (name: string, args?: Record<string, unknown>) =>
  rpc('tools/call', { name, ...(args ? { arguments: args } : {}) });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseToolText(body: request.Response['body']): Record<string, any> {
  expect(body.result).toBeDefined();
  expect(body.result.isError).toBeFalsy();
  return JSON.parse(body.result.content[0].text);
}

const GOLD_ROWS = [
  { guid: 1, name: '甲', race: 1, class: 8, gender: 0, level: 80, side: 0, total_gold: 123456789, total_gold_str: '12345金67银89铜' },
  { guid: 2, name: '乙', race: 10, class: 9, gender: 1, level: 80, side: 1, total_gold: 50, total_gold_str: '0金0银50铜' },
  { guid: 3, name: '丙', race: 2, class: 1, gender: 0, level: 77, side: 1, total_gold: 1, total_gold_str: '0金0银1铜' },
];

describe('POST /api/mcp（无状态 Streamable HTTP）', () => {
  let app: Application;

  beforeEach(() => {
    app = buildApp();
    // 每个 case 用全新进程内计数器(等价于 REDIS 未配置时的兜底口径)
    const counter = new MemoryCounter();
    countMock.mockReset();
    countMock.mockImplementation((key: string, ttl: number) => counter.incr(key, ttl));
  });

  describe('闸门', () => {
    it('当未配置令牌哈希时应 404（端点关闭）', async () => {
      (env as Record<string, unknown>).MCP_TOKEN_SHA256 = '';
      try {
        const res = await call(app, rpc('tools/list'));
        expect(res.status).toBe(404);
        expect(res.body.error.data.code).toBe('NOT_FOUND');
      } finally {
        (env as Record<string, unknown>).MCP_TOKEN_SHA256 = TOKEN_HASH;
      }
    });

    it('当用 GET 访问时应 405 JSON-RPC 信封（不被 SPA 兜底）', async () => {
      const res = await call(app, undefined, { method: 'get' });
      expect(res.status).toBe(405);
      expect(res.body).toMatchObject({ jsonrpc: '2.0', error: { data: { code: 'METHOD_NOT_ALLOWED' } } });
      expect(res.headers['content-type']).toContain('application/json');
    });

    it('当缺少令牌或令牌错误时应 401 且不回显令牌', async () => {
      const missing = await call(app, rpc('tools/list'), { token: null });
      expect(missing.status).toBe(401);
      expect(missing.headers['cache-control']).toBe('no-store');
      expect(missing.body).toMatchObject({ jsonrpc: '2.0', id: 1, error: { data: { code: 'UNAUTHORIZED' } } });

      const wrong = await call(app, rpc('tools/list'), { token: 'acrk_mcp_wrong_token' });
      expect(wrong.status).toBe(401);
      expect(JSON.stringify(wrong.body)).not.toContain('acrk_mcp_wrong_token');
    });

    it('当 JSON-RPC 形状非法时应 400 信封', async () => {
      const res = await call(app, { jsonrpc: '1.0', id: 7, method: 'tools/list' });
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ jsonrpc: '2.0', id: 7, error: { data: { code: 'INVALID_REQUEST' } } });
    });

    it('当调用未知工具时应 404 NOT_FOUND', async () => {
      const res = await call(app, toolCall('list_recent_bans'));
      expect(res.status).toBe(404);
      expect(res.body.error.data.code).toBe('NOT_FOUND');
    });

    it('当同秒内超过令牌 QPS 时应 429 且 Retry-After=1', async () => {
      (env as Record<string, unknown>).MCP_TOKEN_QPS = 1;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 20, 12, 0, 0));
      try {
        const first = await call(app, toolCall('get_online_count'));
        expect(first.status).toBe(200);
        const second = await call(app, toolCall('get_online_count'));
        expect(second.status).toBe(429);
        expect(second.headers['retry-after']).toBe('1');
        expect(second.body.error.data.code).toBe('RATE_LIMITED');
      } finally {
        nowSpy.mockRestore();
        (env as Record<string, unknown>).MCP_TOKEN_QPS = 10;
      }
    });

    it('当日配额耗尽时应 429 且 retryAfterSec 指向北京时间午夜', async () => {
      (env as Record<string, unknown>).MCP_TOKEN_DAILY_QUOTA = 2;
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 20, 15, 0, 0));
      try {
        await call(app, toolCall('get_online_count'));
        await call(app, toolCall('get_online_count'));
        const third = await call(app, toolCall('get_online_count'));
        expect(third.status).toBe(429);
        expect(third.body.error.data.retryAfterSec).toBe(3600);
        expect(third.headers['retry-after']).toBe('3600');
      } finally {
        nowSpy.mockRestore();
        (env as Record<string, unknown>).MCP_TOKEN_DAILY_QUOTA = 5000;
      }
    });
  });

  describe('协议', () => {
    it('当 tools/list 时应返回 12 个工具且不含封禁名单', async () => {
      const res = await call(app, rpc('tools/list'));
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const names = res.body.result.tools.map((t: { name: string }) => t.name);
      expect(names.sort()).toEqual([...EXPECTED_TOOLS].sort());
      expect(names.some((n: string) => /ban/i.test(n))).toBe(false);
      for (const tool of res.body.result.tools) {
        expect(tool.description.length).toBeGreaterThan(10);
        expect(tool.inputSchema.type).toBe('object');
      }
    });

    it('当 initialize 时应返回服务信息', async () => {
      const res = await call(app, {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'unit', version: '0' },
        },
      });
      expect(res.status).toBe(200);
      expect(res.body.result.serverInfo).toEqual({ name: 'acore-ranking', version: 'test' });
    });

    it('当参数不合 schema 时应返回 -32602 且不执行工具', async () => {
      (OnlineService.prototype.getOnlineCount as jest.Mock).mockResolvedValue({ total_count: 1 });
      const res = await call(app, toolCall('get_ranking', { board: 'not_a_board' }));
      expect(res.body.error?.code === -32602 || res.body.result?.isError === true).toBe(true);
      expect(OnlineService.prototype.getOnlineCount).not.toHaveBeenCalled();
    });
  });

  describe('工具', () => {
    it('当查排行榜时应按 limit 截断、补中文职业 / 种族 / 阵营并带站点链接', async () => {
      (RankingService.prototype.getGoldRanking as jest.Mock).mockResolvedValue(GOLD_ROWS);
      const res = await call(app, toolCall('get_ranking', { board: 'gold', limit: 2 }), { host: 'rank.lokta.cn' });
      const output = parseToolText(res.body);
      expect(output.board).toBe('gold');
      expect(output.label).toBe('金币总资产');
      expect(output.total_available).toBe(3);
      expect(output.returned).toBe(2);
      expect(output.url).toBe('https://rank.lokta.cn/ranking');
      expect(output.players).toHaveLength(2);
      expect(output.players[0]).toMatchObject({ name: '甲', faction: 'alliance', race_name: '人类', class_name: '法师' });
      expect(output.players[1]).toMatchObject({ faction: 'horde', race_name: '血精灵', class_name: '术士' });
    });

    it('当按阵营过滤在线玩家时应只返回该阵营', async () => {
      (OnlineService.prototype.getOnlinePlayers as jest.Mock).mockResolvedValue(GOLD_ROWS);
      const res = await call(app, toolCall('list_online_players', { side: 'horde', limit: 50 }));
      const output = parseToolText(res.body);
      expect(output.total_available).toBe(2);
      expect(output.players.every((p: { faction: string }) => p.faction === 'horde')).toBe(true);
    });

    it('当角色不存在时应返回 found=false 而非报错', async () => {
      (CharacterService.prototype.getCharacterInfo as jest.Mock).mockResolvedValue(null);
      const res = await call(app, toolCall('get_character', { name: '不存在' }));
      const output = parseToolText(res.body);
      expect(output.found).toBe(false);
      expect(CharacterService.prototype.getCharacterItems).not.toHaveBeenCalled();
    });

    it('当查拍卖行时应按关键字过滤并给出可读价格 / 剩余时间', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      (AuctionService.prototype.getAuctionList as jest.Mock).mockResolvedValue([
        { item_name: '霜之哀伤', item_entry: 1, quality: 5, owner_name: '甲', start_bid: 10000, last_bid: 20000, buyout_price: 500000, expire_time: nowSec + 90 * 60 },
        { item_name: '铁矿', item_entry: 2, quality: 1, owner_name: '乙', start_bid: 1, last_bid: 0, buyout_price: 0, expire_time: nowSec - 10 },
      ]);
      const res = await call(app, toolCall('list_auctions', { query: '霜', limit: 10 }));
      const output = parseToolText(res.body);
      expect(output.total_available).toBe(1);
      expect(output.auctions[0]).toMatchObject({
        item_name: '霜之哀伤',
        quality_name: '传说(橙色)',
        start_bid_str: '1金0银0铜',
        buyout_price_str: '50金0银0铜',
        expire_in: '1小时30分钟',
      });
    });

    it('当工具执行抛错时应返回 isError 通用文案且不泄露内部信息', async () => {
      (OnlineService.prototype.getOnlineCount as jest.Mock).mockRejectedValue(new Error('db password is secret'));
      const res = await call(app, toolCall('get_online_count'));
      expect(res.status).toBe(200);
      expect(res.body.result.isError).toBe(true);
      expect(res.body.result.content[0].text).toContain('工具执行失败');
      expect(JSON.stringify(res.body)).not.toContain('secret');
    });
  });

  describe('真实 SDK 客户端链路（与主站桥接同款）', () => {
    it('当以 Client + StreamableHTTPClientTransport 接入时应能 initialize → tools/list → tools/call', async () => {
      (OnlineService.prototype.getOnlineCount as jest.Mock).mockResolvedValue({
        total_count: 3,
        alliance_count: 2,
        horde_count: 1,
      });
      const server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      const client = new Client({ name: 'unit-test', version: '0' });
      try {
        const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/api/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${VALID_TOKEN}` } },
        });
        await client.connect(transport);
        const tools = await client.listTools();
        expect(tools.tools.map((t) => t.name).sort()).toEqual([...EXPECTED_TOOLS].sort());
        const result = await client.callTool({ name: 'get_online_count' });
        expect(JSON.parse((result.content as { type: string; text: string }[])[0].text)).toMatchObject({
          total_count: 3,
          horde_count: 1,
        });
      } finally {
        await client.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
