import crypto from 'crypto';
import type { Request } from 'express';

import { env } from '../config/env';
import { McpError, type JsonRpcId } from './error';
import { countWithFallback } from './limiter';
import { MCP_TOOL_BY_NAME } from './tools';

export interface McpGateResult {
  readonly body: Record<string, unknown>;
  readonly id: JsonRpcId;
  readonly clientIp: string;
  readonly tokenName: string;
  readonly toolName: string | null;
}

const CLIENT_IP_MAX = 45;

export function isMcpEnabled(): boolean {
  return env.MCP_TOKEN_SHA256.length > 0;
}

/** SCF 网关把真实来源放在 X-Forwarded-For 首段;缺省回落 socket 地址(本机 / 直连) */
export function resolveClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : '') ||
    req.ip ||
    req.socket.remoteAddress ||
    'unknown';
  return raw.slice(0, CLIENT_IP_MAX);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 全局 express.json 已解析请求体,这里只做 JSON-RPC 2.0 形状校验 */
function parseJsonRpcBody(req: Request): { body: Record<string, unknown>; id: JsonRpcId } {
  if (!req.is('application/json') || !isPlainObject(req.body)) {
    throw new McpError('INVALID_REQUEST', 400, '仅接受 application/json 的单个 JSON-RPC 2.0 对象');
  }
  const body = req.body;
  if (body.jsonrpc !== '2.0' || typeof body.method !== 'string' || body.method.length === 0) {
    throw new McpError('INVALID_REQUEST', 400, '非法 JSON-RPC 2.0 请求');
  }
  const id = body.id;
  if (id !== undefined && id !== null && typeof id !== 'string' && typeof id !== 'number') {
    throw new McpError('INVALID_REQUEST', 400, 'JSON-RPC id 必须为字符串、数字或 null');
  }
  return { body, id: (id ?? null) as JsonRpcId };
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function verifyToken(plaintext: string): boolean {
  const expected = Buffer.from(env.MCP_TOKEN_SHA256, 'hex');
  const actual = Buffer.from(sha256Hex(plaintext), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function authenticate(req: Request): void {
  const header = req.headers.authorization;
  const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
  if (!match || !verifyToken(match[1].trim())) {
    throw new McpError('UNAUTHORIZED', 401, '令牌无效。');
  }
}

function beijingDayWindow(nowMs: number): { dateKey: string; secondsToMidnight: number } {
  const shifted = nowMs + 8 * 3600 * 1000;
  const dayStart = Math.floor(shifted / 86_400_000) * 86_400_000;
  return {
    dateKey: new Date(dayStart).toISOString().slice(0, 10),
    secondsToMidnight: Math.max(1, Math.ceil((dayStart + 86_400_000 - shifted) / 1000)),
  };
}

async function assertWithin(
  key: string,
  ttlSec: number,
  limit: number,
  message: string,
  retryAfterSec: number,
): Promise<void> {
  const count = await countWithFallback(key, ttlSec);
  if (count > limit) {
    throw new McpError('RATE_LIMITED', 429, message, retryAfterSec);
  }
}

function validateToolCall(body: Record<string, unknown>): string {
  const params = body.params;
  if (!isPlainObject(params)) {
    throw new McpError('INVALID_REQUEST', 400, 'tools/call 缺少 params');
  }
  const name = params.name;
  if (typeof name !== 'string' || name.length === 0) {
    throw new McpError('INVALID_REQUEST', 400, 'tools/call 缺少工具名 name');
  }
  if (!MCP_TOOL_BY_NAME.has(name)) {
    throw new McpError('NOT_FOUND', 404, `未知工具:${name}`);
  }
  if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
    throw new McpError('INVALID_REQUEST', 400, '工具 arguments 必须为对象');
  }
  return name;
}

/**
 * 闸门顺序(先便宜后昂贵、先鉴权后计费):
 * ① JSON-RPC 形状 → ② IP 兜底限速 → ③ Bearer 恒定时间鉴权 →
 * ④ 工具名(仅 tools/call)→ ⑤ 令牌 QPS + 日配额(仅 tools/call)。
 */
export async function runMcpGate(req: Request): Promise<McpGateResult> {
  const { body, id } = parseJsonRpcBody(req);
  const clientIp = resolveClientIp(req);

  const now = Date.now();
  const ipBucket = Math.floor(now / 60_000);
  const { dateKey, secondsToMidnight } = beijingDayWindow(now);
  await assertWithin(
    `ip:${clientIp}:${ipBucket}`,
    65,
    env.MCP_IP_RPM,
    '请求过于频繁,请稍后再试',
    Math.max(1, Math.ceil((60_000 - (now % 60_000)) / 1000)),
  );

  authenticate(req);
  const tokenName = env.MCP_TOKEN_NAME;

  let toolName: string | null = null;
  if (body.method === 'tools/call') {
    toolName = validateToolCall(body);
    await assertWithin(
      `qps:${tokenName}:${Math.floor(now / 1000)}`,
      2,
      env.MCP_TOKEN_QPS,
      '令牌调用过于频繁,请稍后再试',
      1,
    );
    await assertWithin(
      `day:${tokenName}:${dateKey}`,
      secondsToMidnight + 60,
      env.MCP_TOKEN_DAILY_QUOTA,
      '令牌今日调用配额已用尽',
      secondsToMidnight,
    );
  }

  return { body, id, clientIp, tokenName, toolName };
}
