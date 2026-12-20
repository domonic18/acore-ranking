import Redis from 'ioredis';
import { env, redisConn } from '../config/env';

export interface RateCounter {
  incr(key: string, ttlSec: number): Promise<number>;
}

/** 进程内固定窗口计数：Redis 未配置 / 未就绪时兜底，冷启动或重新部署后归零 */
export class MemoryCounter implements RateCounter {
  private buckets = new Map<string, { count: number; expiresAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  async incr(key: string, ttlSec: number): Promise<number> {
    const now = this.now();
    const current = this.buckets.get(key);
    if (current && current.expiresAt > now) {
      current.count += 1;
    } else {
      this.buckets.set(key, { count: 1, expiresAt: now + ttlSec * 1000 });
    }
    if (this.buckets.size > 5000) {
      for (const [k, bucket] of this.buckets) {
        if (bucket.expiresAt <= now) this.buckets.delete(k);
      }
    }
    return this.buckets.get(key)!.count;
  }
}

/** Redis 固定窗口计数（INCR + EXPIRE 原子执行），跨进程重启 / 多实例准确 */
export class RedisCounter implements RateCounter {
  constructor(private readonly redis: Redis) {}

  async incr(key: string, ttlSec: number): Promise<number> {
    const results = await this.redis.multi().incr(key).expire(key, ttlSec).exec();
    const first = results?.[0];
    if (!first || first[0]) {
      throw first?.[0] ?? new Error('empty multi result');
    }
    return Number(first[1]);
  }
}

// MCP 专用连接，不复用 cache.service 的 lazyConnect 客户端：那条连接从未 connect()，
// 在此触发会让全站缓存层一并“复活”，超出本次改动范围
let mcpRedis: Redis | null = null;
const memoryCounter = new MemoryCounter();

function getMcpRedis(): Redis | null {
  if (!env.REDIS_CONFIGURED) return null;
  if (!mcpRedis) {
    mcpRedis = new Redis({
      host: redisConn.host,
      port: redisConn.port,
      password: redisConn.password || undefined,
      db: redisConn.db,
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      retryStrategy: (times) => Math.min(times * 1000, 10_000),
      keyPrefix: 'mcp:',
    });
    mcpRedis.on('error', () => {
      // 连接失败静默重试，计数回落进程内
    });
  }
  if (mcpRedis.status === 'wait') {
    mcpRedis.connect().catch(() => undefined);
  }
  return mcpRedis.status === 'ready' ? mcpRedis : null;
}

/**
 * 限速 / 配额计数：Redis 就绪则用 Redis，否则（未配置、连接中、命令失败）回落进程内。
 * 单容器 + 单已知消费方下两种口径都足以兜住失控调用，差别只在日配额是否跨冷启动累计。
 */
export async function countWithFallback(key: string, ttlSec: number): Promise<number> {
  const redis = getMcpRedis();
  if (redis) {
    try {
      return await new RedisCounter(redis).incr(key, ttlSec);
    } catch {
      // 落到进程内
    }
  }
  return memoryCounter.incr(key, ttlSec);
}
