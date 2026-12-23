import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import { env } from './config/env';

import { requestLogger } from './middleware/request-logger';
import { errorHandler } from './middleware/error-handler';
import { responseFormatter } from './middleware/response-formatter';
import { iframeCors } from './middleware/iframe-cors';
import { compressionMiddleware, restoreBrowserAcceptEncoding } from './middleware/compression';
import { setAssetCacheHeaders } from './middleware/static-cache';
import { topLevelRedirect } from './middleware/top-level-redirect';

import onlineRoutes from './routes/online.routes';
import rankingRoutes from './routes/ranking.routes';
import hardcoreRoutes from './routes/hardcore.routes';
import achievementRoutes from './routes/achievement.routes';
import banlistRoutes from './routes/banlist.routes';
import characterRoutes from './routes/character.routes';
import healthRoutes from './routes/health.routes';
import playermapRoutes from './routes/playermap.routes';
import encounterRoutes from './routes/encounter.routes';
import auctionRoutes from './routes/auction.routes';
import mcpRoutes from './routes/mcp.routes';
import trafficRoutes from './routes/traffic.routes';
import { areDataSourcesReady, waitForDataSourcesReady } from './config/database';

export function createApp(): Application {
  const app = express();
  // 网关注入的 X-Forwarded-For 首段才是客户端；不设时 req.ip（请求日志）恒为 127.0.0.1
  app.set('trust proxy', true);

  app.use(helmet({ frameguard: false }));
  app.use(iframeCors);
  app.use(cors({
    origin: env.ALLOWED_ORIGINS.split(',') || '*',
    credentials: true,
  }));

  // 网关改写 Accept-Encoding：先为浏览器请求恢复可接受编码，再进压缩协商（静态 chunk 与 API JSON 同时受益）
  app.use(restoreBrowserAcceptEncoding);
  app.use(compressionMiddleware);

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(requestLogger);
  app.use(responseFormatter);
  // 低调模式跳转须排在静态与 SPA 兜底之前（否则 "/" 被 index.html 接走）；iframe / /api / 静态资源放行
  app.use(topLevelRedirect);

  // 静态资源优先，不经过 API 路由层和数据库检查
  const publicDir = path.join(__dirname, 'public');
  // assets/ 下只有带内容哈希的 Vite 产物给 immutable；原样拷贝的 icons / maps 等无哈希文件保持协商缓存
  app.use('/assets', express.static(path.join(publicDir, 'assets'), { setHeaders: setAssetCacheHeaders }));
  app.use(express.static(publicDir));

  // API 路由健康检查：数据库未就绪时先等待（冷启动窗口），超时再返回 503
  // /internal/* 访问统计只依赖 Redis，不在冷启动窗口陪等数据库
  app.use('/api', async (req, res, next) => {
    if (req.path === '/health' || req.path.startsWith('/internal/') || areDataSourcesReady()) {
      next();
      return;
    }
    const ready = await waitForDataSourcesReady(10_000);
    if (ready) {
      next();
      return;
    }
    res.status(503).json({
      success: false,
      error: 'Database not available, please retry later / 数据库暂不可用，请稍后重试',
    });
  });

  app.use('/api/online', onlineRoutes);
  app.use('/api/ranking', rankingRoutes);
  app.use('/api/hardcore', hardcoreRoutes);
  app.use('/api/achievement', achievementRoutes);
  app.use('/api/banlist', banlistRoutes);
  app.use('/api/character', characterRoutes);
  app.use('/api/health', healthRoutes);
  app.use('/api/playermap', playermapRoutes);
  app.use('/api/encounter', encounterRoutes);
  app.use('/api/auction', auctionRoutes);
  // MCP 端点(POST /api/mcp,小塔助手等外部客户端);必须先于 SPA 兜底注册
  app.use('/api/mcp', mcpRoutes);
  // 访问统计(页面埋点 + 契约 v1 导出,供 acore-portal 拉取);必须先于 SPA 兜底注册
  app.use('/api/internal/traffic', trafficRoutes);

  // SPA fallback：前端路由回退到 index.html
  app.get('*', (_req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  });

  app.use(errorHandler);
  return app;
}
