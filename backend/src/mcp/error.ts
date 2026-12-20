import type { Response } from 'express';
import { logger } from '../middleware/request-logger';

export type JsonRpcId = string | number | null;

export type McpErrorCode =
  | 'INVALID_REQUEST'
  | 'METHOD_NOT_ALLOWED'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'RATE_LIMITED'
  | 'INTERNAL';

const JSON_RPC_CODES: Record<McpErrorCode, number> = {
  INVALID_REQUEST: -32600,
  METHOD_NOT_ALLOWED: -32600,
  NOT_FOUND: -32601,
  UNAUTHORIZED: -32001,
  RATE_LIMITED: -32002,
  INTERNAL: -32603,
};

export class McpError extends Error {
  constructor(
    readonly code: McpErrorCode,
    readonly status: number,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

export function extractJsonRpcId(body: unknown): JsonRpcId {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const id = (body as Record<string, unknown>).id;
  if (typeof id === 'string' || typeof id === 'number' || id === null) return id;
  return null;
}

/** MCP 统一错误出口：McpError → JSON-RPC 2.0 错误信封（data.code 为稳定机器码，限速附 retryAfterSec） */
export function sendMcpError(res: Response, error: unknown, id: JsonRpcId = null): void {
  let mcpError: McpError;
  if (error instanceof McpError) {
    mcpError = error;
  } else {
    logger.error({ err: error }, 'MCP request failed / MCP 请求处理失败');
    mcpError = new McpError('INTERNAL', 500, '服务内部错误');
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  if (mcpError.retryAfterSec !== undefined) {
    res.setHeader('Retry-After', String(mcpError.retryAfterSec));
  }
  res.setHeader('Cache-Control', 'no-store');
  res.status(mcpError.status).json({
    jsonrpc: '2.0',
    id,
    error: {
      code: JSON_RPC_CODES[mcpError.code],
      message: mcpError.message,
      data: {
        code: mcpError.code,
        ...(mcpError.retryAfterSec !== undefined ? { retryAfterSec: mcpError.retryAfterSec } : {}),
      },
    },
  });
}
