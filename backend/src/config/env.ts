/**
 * Centralized environment variable validation and loading.
 * Provides type-safe access to all environment variables with sensible defaults.
 * Supports both connection-string and split-field styles.
 */

function getEnv(key: string, defaultValue?: string): string {
  const value = process.env[key];
  if (value === undefined) {
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

function getEnvInt(key: string, defaultValue?: number): number {
  const raw = process.env[key];
  if (raw === undefined) {
    if (defaultValue !== undefined) return defaultValue;
    throw new Error(`Missing required environment variable: ${key}`);
  }
  const parsed = parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Environment variable ${key} must be a valid integer, got: ${raw}`);
  }
  return parsed;
}

interface MysqlConn {
  host: string;
  port: number;
  user: string;
  pass: string;
}

function parseMysqlUrl(url?: string): MysqlConn | null {
  if (!url) return null;
  // mysql://user:pass@host:port
  const m = url.match(/^mysql:\/\/([^:]+):([^@]+)@([^:]+)(?::(\d+))?\/?$/i);
  if (!m) return null;
  return {
    user: decodeURIComponent(m[1]),
    pass: decodeURIComponent(m[2]),
    host: m[3],
    port: m[4] ? parseInt(m[4], 10) : 3306,
  };
}

interface RedisConn {
  host: string;
  port: number;
  password: string;
  db: number;
}

function parseRedisUrl(url?: string): RedisConn | null {
  if (!url) return null;
  // redis://[:password@]host[:port][/db]
  const m = url.match(/^redis:\/\/(?::([^@]*)@)?([^:/]+)(?::(\d+))?(?:\/(\d+))?\/?$/i);
  if (!m) return null;
  return {
    host: m[2],
    port: m[3] ? parseInt(m[3], 10) : 6379,
    password: m[1] ? decodeURIComponent(m[1]) : '',
    db: m[4] ? parseInt(m[4], 10) : 0,
  };
}

export const dbConn = parseMysqlUrl(process.env.DB_URL) ?? {
  host: '127.0.0.1',
  port: 3306,
  user: 'acore',
  pass: 'acore',
};

export const redisConn = parseRedisUrl(process.env.REDIS_URL) ?? {
  host: '127.0.0.1',
  port: 6379,
  password: '',
  db: 0,
};

// MCP 令牌只存 SHA-256 哈希(64 位十六进制);未配置 = MCP 端点关闭
const mcpTokenSha256 = (process.env.MCP_TOKEN_SHA256 ?? '').trim().toLowerCase();
if (mcpTokenSha256 && !/^[0-9a-f]{64}$/.test(mcpTokenSha256)) {
  throw new Error('Environment variable MCP_TOKEN_SHA256 must be 64 hex characters (sha256 of the token)');
}

// 访问统计导出令牌只存 SHA-256 哈希(64 位十六进制);未配置 = 埋点与导出端点关闭
const trafficTokenSha256 = (process.env.TRAFFIC_EXPORT_TOKEN_SHA256 ?? '').trim().toLowerCase();
if (trafficTokenSha256 && !/^[0-9a-f]{64}$/.test(trafficTokenSha256)) {
  throw new Error('Environment variable TRAFFIC_EXPORT_TOKEN_SHA256 must be 64 hex characters (sha256 of the token)');
}

export const env = {
  // Application
  NODE_ENV: getEnv('NODE_ENV', 'production'),
  PORT: getEnvInt('PORT', 9000),
  LOG_LEVEL: getEnv('LOG_LEVEL', 'info'),
  APP_VERSION: getEnv('APP_VERSION', 'dev'),

  // Database names only (connection via DB_URL)
  DB_AUTH: getEnv('DB_AUTH', 'acore_auth'),
  DB_CHARACTERS: getEnv('DB_CHARACTERS', 'acore_characters'),
  DB_WORLD: getEnv('DB_WORLD', 'acore_world'),

  // Redis (connection via REDIS_URL)
  REDIS_EXPIRE_TIME: getEnvInt('REDIS_EXPIRE_TIME', 300),

  // CORS / iframe
  ALLOWED_ORIGINS: getEnv('ALLOWED_ORIGINS', '*'),

  // 低调模式：浏览器顶层打开本站（地址栏直达）即 302 到该地址（默认数据库站）；空串 = 关闭。
  // 只影响 document 导航，门户 iframe 嵌入 / /api / 静态资源放行（见 middleware/top-level-redirect.ts）
  TOP_LEVEL_REDIRECT_URL: getEnv('TOP_LEVEL_REDIRECT_URL', 'https://db.lokta.cn/'),

  // Achievement
  RECENT_ACHIEVEMENT_LIMIT: getEnvInt('RECENT_ACHIEVEMENT_LIMIT', 50),

  // MCP（外部客户端只读查询，如主站小塔助手）
  MCP_TOKEN_NAME: getEnv('MCP_TOKEN_NAME', 'portal-assistant'),
  MCP_TOKEN_SHA256: mcpTokenSha256,
  // 令牌级限速：每秒调用数 + 每日调用总量（北京时间日切）
  MCP_TOKEN_QPS: getEnvInt('MCP_TOKEN_QPS', 10),
  MCP_TOKEN_DAILY_QUOTA: getEnvInt('MCP_TOKEN_DAILY_QUOTA', 5000),
  // 单 IP 每分钟请求数兜底（先于鉴权的廉价闸门）
  MCP_IP_RPM: getEnvInt('MCP_IP_RPM', 120),

  // 访问统计（服务流量导出契约 v1：页面埋点 → Redis 聚合 → acore-portal 定时拉取；在 SCF 控制台维护）
  // 数据落 REDIS_URL 指向的实例；未配置哈希 = /api/internal/traffic 整体关闭（404）
  TRAFFIC_EXPORT_TOKEN_SHA256: trafficTokenSha256,

  // Redis 是否显式配置：redisConn 缺省回落 127.0.0.1，无法据此判断
  REDIS_CONFIGURED: process.env.REDIS_URL !== undefined,
} as const;

export const isDevelopment = env.NODE_ENV === 'development';
export const isProduction = env.NODE_ENV === 'production';
