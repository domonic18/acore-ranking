import crypto from 'crypto';
import Redis from 'ioredis';
import { z } from 'zod';

import { env, redisConn } from '../config/env';
import { MemoryCounter, RedisCounter } from '../mcp/limiter';

/**
 * 访问统计(服务流量导出契约 v1,生产者):页面 PV / UV 的业务口径。
 *
 * 前端 beacon 上报页面路径 → 服务端剔除爬虫、归一成「页面键 + 功能键」后按 UTC 整点
 * 累加到 Redis,北京自然日另计 PV(INCR)与 UV(HyperLogLog);acore-portal 每 5 分钟
 * 带 Bearer 拉取导出端点。技术口径(按 kind / 路由 / 状态码的 hours / days)本服务
 * 不产出,按契约给空数组;只输出可选的 business 段。
 */

/** 契约 service 标识,须等于门户登记的源 id */
export const TRAFFIC_SERVICE_ID = 'acore-ranking';
/** 契约单次导出跨度上限 */
export const TRAFFIC_EXPORT_MAX_SPAN_MS = 7 * 86_400_000;
/** 单 IP 每分钟埋点上限,超出静默丢弃(不计数也不报错) */
const BEACON_RPM = 120;
/** 单小时页面键基数上限:超出后新页面并入 /other,防爬虫扫角色把 Redis 与导出体积撑爆 */
const PAGE_CARDINALITY_CAP = 200;
/** 角色名解码后长度上限(WoW 角色名最长 12 字符,这里只防异常输入) */
const CHARACTER_NAME_MAX = 64;
/** 保留 35 天:覆盖门户 48h 回补窗口与看板 30 天区间 */
const RETENTION_SEC = 35 * 86_400;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * HOUR_MS;
const OTHER_PAGE = '/other';
const OTHER_FEATURE = 'other';
const OTHER: BeaconPage = { page: OTHER_PAGE, feature: OTHER_FEATURE };

const BOT_UA_RE =
  /bot|spider|crawl|slurp|curl|wget|python|okhttp|headless|lighthouse|phantom|prerender|puppeteer|playwright|selenium|libwww|java\/|bingpreview|facebookexternalhit|semrush|ahrefs|mj12|dotbot|petalbot|yandex|baidu/i;

export class TrafficError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'TrafficError';
  }
}

export function isTrafficEnabled(): boolean {
  return env.TRAFFIC_EXPORT_TOKEN_SHA256.length > 0;
}

export function isBotUserAgent(userAgent: string | undefined): boolean {
  return userAgent !== undefined && BOT_UA_RE.test(userAgent);
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 恒定时间比对,与 MCP 令牌同口径 */
export function verifyTrafficToken(plaintext: string): boolean {
  const expected = Buffer.from(env.TRAFFIC_EXPORT_TOKEN_SHA256, 'hex');
  const actual = Buffer.from(sha256Hex(plaintext), 'hex');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/* ------------------------------------------------------------------ *
 * 路径归一(纯函数)
 * ------------------------------------------------------------------ */

export interface BeaconPage {
  /** 页面键(契约 ≤128):列表页 = 路径本身;角色页 = /character/<小写角色名>;未知 / 非法路径归 /other */
  page: string;
  /** 功能键(契约 ≤32):页面种类 */
  feature: string;
}

/** React Router 的单段路由 → 功能键(= 段名) */
const KIND_PAGES = new Set([
  'online',
  'ranking',
  'hardcore',
  'encounter',
  'auction',
  'achievement',
  'banlist',
  'playermap',
]);

function decodeCharacterName(segment: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment).trim().toLowerCase();
  } catch {
    return null;
  }
  return decoded.length > 0 && decoded.length <= CHARACTER_NAME_MAX && /^[\p{L}\p{N}]+$/u.test(decoded)
    ? decoded
    : null;
}

/** 与前端 createBrowserRouter 的路由表对齐;查询串与 hash 不计入页面键 */
export function normalizeBeaconPath(rawPath: string): BeaconPage {
  const segments = rawPath
    .split('#')[0]!
    .split('?')[0]!
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length === 0) return { page: '/', feature: 'home' };
  const [head, second, ...rest] = segments.map((s) => s.toLowerCase());
  if (segments.length === 1) {
    return KIND_PAGES.has(head) ? { page: `/${head}`, feature: head } : OTHER;
  }
  if (rest.length > 0) return OTHER;
  if (head === 'character') {
    const name = decodeCharacterName(second);
    return name ? { page: `/character/${name}`, feature: 'character' } : OTHER;
  }
  if (head === 'widget' && second === 'online') return { page: '/widget/online', feature: 'widget' };
  return OTHER;
}

/* ------------------------------------------------------------------ *
 * Redis:专用连接 + 键
 * ------------------------------------------------------------------ */

// 与 MCP 同款专用连接,不复用 config/redis.ts 的 lazyConnect 缓存客户端:那条从未 connect(),
// 在此触发会让全站缓存层一并“复活”,超出本功能范围。键不带 keyPrefix,Lua / 管道里写全名。
let trafficRedis: Redis | null = null;
const memoryCounter = new MemoryCounter();

function client(): Redis | null {
  if (!env.REDIS_CONFIGURED) return null;
  if (!trafficRedis) {
    trafficRedis = new Redis({
      host: redisConn.host,
      port: redisConn.port,
      password: redisConn.password || undefined,
      db: redisConn.db,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 1000, 10_000),
    });
    trafficRedis.on('error', () => {
      // 连接失败静默重试:埋点丢弃、导出 503
    });
  }
  if (trafficRedis.status === 'wait') {
    trafficRedis.connect().catch(() => undefined);
  }
  return trafficRedis;
}

/** 取就绪连接:waitMs > 0 时最多等一次建连(导出路径),否则未就绪即 null(埋点路径丢弃) */
async function readyRedis(waitMs: number): Promise<Redis | null> {
  const redis = client();
  if (!redis) return null;
  if (redis.status === 'ready') return redis;
  if (waitMs <= 0) return null;
  return new Promise((resolve) => {
    const finish = (value: Redis | null): void => {
      clearTimeout(timer);
      redis.off('ready', onReady);
      redis.off('end', onFail);
      redis.off('error', onFail);
      resolve(value);
    };
    const onReady = (): void => finish(redis);
    const onFail = (): void => finish(null);
    const timer = setTimeout(finish, waitMs, null);
    redis.once('ready', onReady);
    redis.once('end', onFail);
    redis.once('error', onFail);
  });
}

function assertExec(results: [Error | null, unknown][] | null): asserts results {
  if (!results) throw new Error('empty pipeline result');
  for (const [err] of results) {
    if (err) throw err;
  }
}

function floorHour(at: Date): Date {
  return new Date(Math.floor(at.getTime() / HOUR_MS) * HOUR_MS);
}

function beijingDayStartMs(ms: number): number {
  return Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS) * DAY_MS - BEIJING_OFFSET_MS;
}

export function beijingDayKey(at: Date): string {
  return new Date(beijingDayStartMs(at.getTime()) + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
}

const pagesKey = (hour: Date): string => `traffic:pages:${hour.toISOString().slice(0, 13).replace(/[-T]/g, '')}`;
const featuresKey = (hour: Date): string => `traffic:features:${hour.toISOString().slice(0, 13).replace(/[-T]/g, '')}`;
const pvKey = (day: string): string => `traffic:pv:${day}`;
const uvKey = (day: string): string => `traffic:uv:${day}`;

/** 哈希键已存在则直接累加,否则超过基数上限时改记到兜底键(与 wowdb 同款) */
const CAPPED_HINCRBY_SCRIPT = `
local target = ARGV[1]
if redis.call('HEXISTS', KEYS[1], target) == 0 and redis.call('HLEN', KEYS[1]) >= tonumber(ARGV[2]) then
  target = ARGV[3]
end
return redis.call('HINCRBY', KEYS[1], target, 1)
`;

async function withinBeaconLimit(redis: Redis, ip: string, at: Date): Promise<boolean> {
  const key = `traffic:rl:beacon:${ip}:${Math.floor(at.getTime() / 60_000)}`;
  try {
    return (await new RedisCounter(redis).incr(key, 65)) <= BEACON_RPM;
  } catch {
    return (await memoryCounter.incr(key, 65)) <= BEACON_RPM;
  }
}

/** 进程内首笔埋点等 Redis 握手的最长时间:只等这一次,之后未就绪(重连中)一律直接丢弃 */
const FIRST_BEACON_READY_WAIT_MS = 1_000;
let firstBeaconSeen = false;

/** 记一次页面访问;Redis 未配置 / 未就绪 / 超频 / 写入失败 → false(调用方静默丢弃) */
export async function recordPageView(input: { path: string; ip: string; at?: Date }): Promise<boolean> {
  // 懒连接在首笔到来时才发起握手,不等的话每次冷启动 / 发布都恰好丢第一笔访问;
  // 只在首笔上等,Redis 故障时至多拖慢一个请求,不会把整段故障期的埋点都挂住
  const redis = await readyRedis(firstBeaconSeen ? 0 : FIRST_BEACON_READY_WAIT_MS);
  firstBeaconSeen = true;
  if (!redis) return false;
  const at = input.at ?? new Date();
  if (!(await withinBeaconLimit(redis, input.ip, at))) return false;

  const { page, feature } = normalizeBeaconPath(input.path);
  const hour = floorHour(at);
  const day = beijingDayKey(at);
  const visitor = crypto.createHash('sha256').update(`${day}|${input.ip}`, 'utf8').digest('base64');
  const results = await redis
    .multi()
    .eval(CAPPED_HINCRBY_SCRIPT, 1, pagesKey(hour), page, String(PAGE_CARDINALITY_CAP), OTHER_PAGE)
    .hincrby(featuresKey(hour), feature, 1)
    .incr(pvKey(day))
    .pfadd(uvKey(day), visitor)
    .expire(pagesKey(hour), RETENTION_SEC)
    .expire(featuresKey(hour), RETENTION_SEC)
    .expire(pvKey(day), RETENTION_SEC)
    .expire(uvKey(day), RETENTION_SEC)
    .exec();
  assertExec(results);
  return true;
}

/* ------------------------------------------------------------------ *
 * 导出
 * ------------------------------------------------------------------ */

const nonNegativeInt = z.number().int().min(0);

/** 契约 v1 自检:按契约边界重建 schema,导出前 parse 一次,漂移即 500 而非静默发出非法载荷 */
const trafficExportSchema = z.object({
  version: z.literal(1),
  service: z.string().min(1).max(64),
  generatedAt: z.string().datetime(),
  range: z.object({ from: z.string().datetime(), to: z.string().datetime() }),
  hours: z.array(z.never()),
  days: z.array(z.never()),
  business: z.object({
    hours: z.array(
      z.object({
        hour: z.string().datetime(),
        partial: z.boolean(),
        pv: nonNegativeInt,
        pages: z
          .array(z.object({ page: z.string().min(1).max(128), pv: nonNegativeInt }))
          .max(PAGE_CARDINALITY_CAP + 1),
        features: z.array(z.object({ feature: z.string().min(1).max(32), pv: nonNegativeInt })),
        terms: z.array(z.never()),
      }),
    ),
    days: z.array(
      z.object({
        day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        pv: nonNegativeInt,
        uv: nonNegativeInt,
      }),
    ),
  }),
});

export type TrafficExport = z.infer<typeof trafficExportSchema>;
export type TrafficBusinessHour = TrafficExport['business']['hours'][number];
export type TrafficBusinessDay = TrafficExport['business']['days'][number];

function sortedRows(raw: Record<string, string>): [string, number][] {
  return Object.entries(raw)
    .map(([key, pv]): [string, number] => [key, Number(pv)])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** 一个 UTC 整点桶;页面与功能都为空(无人访问)返回 null,导出时跳过 */
export function buildBusinessHour(
  hour: Date,
  currentHourMs: number,
  pagesRaw: Record<string, string>,
  featuresRaw: Record<string, string>,
): TrafficBusinessHour | null {
  const pages = sortedRows(pagesRaw).map(([page, pv]) => ({ page, pv }));
  const features = sortedRows(featuresRaw).map(([feature, pv]) => ({ feature, pv }));
  if (pages.length === 0 && features.length === 0) return null;
  return {
    hour: hour.toISOString(),
    partial: hour.getTime() === currentHourMs,
    pv: pages.reduce((sum, row) => sum + row.pv, 0),
    pages,
    features,
    terms: [],
  };
}

/** 一个北京自然日;零 PV 且零 UV 返回 null */
export function buildBusinessDay(day: string, pv: string | null, uv: number | null): TrafficBusinessDay | null {
  const dayPv = Number(pv ?? 0);
  const dayUv = Number(uv ?? 0);
  if (dayPv === 0 && dayUv === 0) return null;
  return { day, pv: dayPv, uv: dayUv };
}

/**
 * 导出 [floor(from), floor(to)] 各整点桶(当前小时标 partial)与覆盖到的北京自然日。
 * 区间校验在路由层;Redis 未配置 / 未就绪 → 503。
 */
export async function exportTraffic(range: { from: Date; to: Date }, now: Date = new Date()): Promise<TrafficExport> {
  const redis = await readyRedis(3000);
  if (!redis) throw new TrafficError('traffic store unavailable', 503);

  const from = floorHour(range.from);
  const to = floorHour(range.to);
  const currentHourMs = floorHour(now).getTime();

  const hours: TrafficBusinessHour[] = [];
  for (let ts = from.getTime(); ts <= to.getTime(); ts += HOUR_MS) {
    const hour = new Date(ts);
    const results = await redis.pipeline().hgetall(pagesKey(hour)).hgetall(featuresKey(hour)).exec();
    assertExec(results);
    const built = buildBusinessHour(
      hour,
      currentHourMs,
      results[0][1] as Record<string, string>,
      results[1][1] as Record<string, string>,
    );
    if (built) hours.push(built);
  }

  const days: TrafficBusinessDay[] = [];
  for (let ts = beijingDayStartMs(from.getTime()); ts <= beijingDayStartMs(to.getTime()); ts += DAY_MS) {
    const day = new Date(ts + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
    const results = await redis.multi().get(pvKey(day)).pfcount(uvKey(day)).exec();
    assertExec(results);
    const built = buildBusinessDay(day, results[0][1] as string | null, results[1][1] as number | null);
    if (built) days.push(built);
  }

  return trafficExportSchema.parse({
    version: 1,
    service: TRAFFIC_SERVICE_ID,
    generatedAt: now.toISOString(),
    range: { from: from.toISOString(), to: range.to.toISOString() },
    hours: [],
    days: [],
    business: { hours, days },
  });
}
