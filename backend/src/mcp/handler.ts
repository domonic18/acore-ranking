import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';

import { env } from '../config/env';
import { runMcpGate, type McpGateResult } from './gate';
import { logger } from '../middleware/request-logger';
import type { AnyMcpToolDefinition, McpToolContext } from './tools';
import { MCP_TOOLS } from './tools';

function resolveSiteBaseUrl(req: Request): string {
  const proto = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim()
    : 'https';
  const host = req.headers.host ?? 'rank.lokta.cn';
  return `${proto}://${host}`;
}

function toolContext(req: Request, gate: McpGateResult): McpToolContext {
  return {
    tokenName: gate.tokenName,
    clientIp: gate.clientIp,
    siteBaseUrl: resolveSiteBaseUrl(req),
  };
}

/** 审计走结构化日志(本服务无自有库):不落令牌、不落完整参数 */
function auditToolCall(
  gate: McpGateResult,
  toolName: string,
  ok: boolean,
  startedAt: number,
  resultCount: number | null,
): void {
  logger.info(
    {
      mcp: 'tool_call',
      tokenName: gate.tokenName,
      tool: toolName,
      ok,
      resultCount,
      durationMs: Math.max(0, Date.now() - startedAt),
      ip: gate.clientIp,
    },
    `MCP ${ok ? 'ok' : 'fail'} ${toolName}`,
  );
}

async function executeTool(
  definition: AnyMcpToolDefinition,
  rawArgs: unknown,
  req: Request,
  gate: McpGateResult,
) {
  const startedAt = Date.now();
  const toolName = definition.name;
  try {
    const result = await definition.execute((rawArgs ?? {}) as never, toolContext(req, gate));
    auditToolCall(gate, toolName, true, startedAt, result.resultCount);
    return { content: [{ type: 'text' as const, text: JSON.stringify(result.output) }] };
  } catch (error) {
    logger.error({ err: error, tool: toolName }, 'MCP tool failed / MCP 工具执行失败');
    auditToolCall(gate, toolName, false, startedAt, null);
    return {
      content: [{ type: 'text' as const, text: '工具执行失败,请稍后重试。' }],
      isError: true,
    };
  }
}

/**
 * 无状态 Streamable HTTP 入口:每个请求独立创建 McpServer + Transport,会话不落盘,
 * 适配 SCF 冻结 / 扩容语义。全局 express.json 已解析请求体,直接透传给 Transport。
 */
export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  const gate = await runMcpGate(req);

  const server = new McpServer({ name: 'acore-ranking', version: env.APP_VERSION });
  for (const definition of MCP_TOOLS) {
    server.registerTool(
      definition.name,
      {
        title: definition.title,
        description: definition.description,
        inputSchema: definition.inputSchema,
      },
      async (args: unknown) => executeTool(definition, args, req, gate),
    );
  }

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });

  await server.connect(transport);
  await transport.handleRequest(req, res, gate.body);
}
