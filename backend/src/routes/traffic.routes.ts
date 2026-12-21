import { Router, type Response } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../middleware/async-handler';
import { logger } from '../middleware/request-logger';
import {
  TRAFFIC_EXPORT_MAX_SPAN_MS,
  exportTraffic,
  isBotUserAgent,
  isTrafficEnabled,
  recordPageView,
  verifyTrafficToken,
} from '../services/traffic.service';

/**
 * 访问统计端点(服务流量导出契约 v1):
 * - POST /beacon  前端页面访问埋点(同源、无鉴权、IP 限频、爬虫 UA 直接丢弃),恒 204;
 * - GET /         导出端点(Bearer 令牌,acore-portal 定时拉取),区间参数 from / to(ISO 8601)。
 * 两者都只依赖 Redis,挂在 app.ts 的 /api 数据库就绪守卫之外(冷启动窗口不等 DB)。
 */

const router = Router();

const beaconBodySchema = z.object({
  type: z.literal('page'),
  path: z.string().min(1).max(512),
});

const exportQuerySchema = z.object({
  from: z.string().datetime({ offset: true }),
  to: z.string().datetime({ offset: true }),
});

function sendError(res: Response, status: number, error: string): void {
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).json({ success: false, error });
}

// 未配置令牌哈希 = 埋点与导出整体关闭(与 MCP 同口径,避免部署后“半开”)
router.use((_req, res, next) => {
  if (!isTrafficEnabled()) {
    sendError(res, 404, 'Not Found');
    return;
  }
  next();
});

router.post(
  '/beacon',
  asyncHandler(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = beaconBodySchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, 400, 'Invalid beacon body');
      return;
    }
    if (isBotUserAgent(req.headers['user-agent'])) {
      res.status(204).end();
      return;
    }
    const ip = (req.ip ?? req.socket.remoteAddress ?? 'unknown').slice(0, 45);
    try {
      await recordPageView({ path: parsed.data.path, ip });
    } catch (err) {
      // 统计不阻塞页面:写入失败只记日志
      logger.warn({ err }, 'traffic beacon dropped / 访问埋点丢弃');
    }
    res.status(204).end();
  }),
);

// 非 POST 的 /beacon 显式 405,否则 GET 会被 SPA 兜底成 index.html
router.all('/beacon', (_req, res) => {
  sendError(res, 405, 'Method Not Allowed');
});

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const header = req.headers.authorization;
    const match = typeof header === 'string' ? /^Bearer\s+(.+)$/i.exec(header.trim()) : null;
    if (!match || !verifyTrafficToken(match[1].trim())) {
      sendError(res, 401, 'Unauthorized');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    const query = exportQuerySchema.safeParse(req.query);
    if (!query.success) {
      sendError(res, 400, 'from and to must be ISO 8601 timestamps');
      return;
    }
    const from = new Date(query.data.from);
    const to = new Date(query.data.to);
    if (from.getTime() >= to.getTime()) {
      sendError(res, 400, 'from must be earlier than to');
      return;
    }
    if (to.getTime() - from.getTime() > TRAFFIC_EXPORT_MAX_SPAN_MS) {
      sendError(res, 422, 'range span exceeds 7 days');
      return;
    }
    res.json(await exportTraffic({ from, to }));
  }),
);

export default router;
