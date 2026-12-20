import { Router } from 'express';

import { extractJsonRpcId, McpError, sendMcpError } from '../mcp/error';
import { isMcpEnabled } from '../mcp/gate';
import { handleMcpRequest } from '../mcp/handler';

const router = Router();

// 未配置令牌哈希 = 端点关闭,避免部署后“半开”
router.use((_req, res, next) => {
  if (!isMcpEnabled()) {
    sendMcpError(res, new McpError('NOT_FOUND', 404, 'MCP 未启用'));
    return;
  }
  next();
});

// 显式拒绝非 POST:否则 GET 会被 SPA 兜底成 index.html
router.use((req, res, next) => {
  if (req.method !== 'POST') {
    sendMcpError(res, new McpError('METHOD_NOT_ALLOWED', 405, '仅支持 POST 请求'));
    return;
  }
  next();
});

// 不走 asyncHandler:错误要落成 JSON-RPC 信封,而非全局 errorHandler 的 {success,error}
router.post('/', (req, res) => {
  void handleMcpRequest(req, res).catch((error: unknown) =>
    sendMcpError(res, error, extractJsonRpcId(req.body)),
  );
});

export default router;
