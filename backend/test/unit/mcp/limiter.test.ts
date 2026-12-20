import { MemoryCounter } from '../../../src/mcp/limiter';

describe('MemoryCounter', () => {
  it('当同一 key 在窗口内重复计数时应累加,不同 key 互不影响', async () => {
    let now = 1_000_000;
    const counter = new MemoryCounter(() => now);

    await expect(counter.incr('a', 60)).resolves.toBe(1);
    await expect(counter.incr('a', 60)).resolves.toBe(2);
    await expect(counter.incr('a', 60)).resolves.toBe(3);
    await expect(counter.incr('b', 60)).resolves.toBe(1);
  });

  it('当 key 超过 ttl 时应从 1 重新计数', async () => {
    let now = 1_000_000;
    const counter = new MemoryCounter(() => now);

    await counter.incr('a', 2);
    await counter.incr('a', 2);
    now += 2_000;
    await expect(counter.incr('a', 2)).resolves.toBe(1);
  });

  it('当桶数量超过上限时应清理已过期的桶', async () => {
    let now = 0;
    const counter = new MemoryCounter(() => now);

    for (let i = 0; i < 5001; i++) {
      await counter.incr(`k${i}`, 1);
    }
    now += 5_000;
    await expect(counter.incr('fresh', 1)).resolves.toBe(1);
  });
});
