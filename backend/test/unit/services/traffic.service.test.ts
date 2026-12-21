import crypto from 'crypto';

const TOKEN = 'acrk_traffic_unit_token';
const TOKEN_HASH = crypto.createHash('sha256').update(TOKEN, 'utf8').digest('hex');

jest.mock('../../../src/config/env', () => {
  const actual = jest.requireActual('../../../src/config/env');
  return {
    ...actual,
    env: { ...actual.env, REDIS_CONFIGURED: false, TRAFFIC_EXPORT_TOKEN_SHA256: TOKEN_HASH },
  };
});

import {
  beijingDayKey,
  buildBusinessDay,
  buildBusinessHour,
  isBotUserAgent,
  isTrafficEnabled,
  normalizeBeaconPath,
  recordPageView,
  verifyTrafficToken,
} from '../../../src/services/traffic.service';

describe('normalizeBeaconPath', () => {
  it.each([
    ['/', '/', 'home'],
    ['', '/', 'home'],
    ['/ranking', '/ranking', 'ranking'],
    ['/online', '/online', 'online'],
    ['/hardcore', '/hardcore', 'hardcore'],
    ['/encounter', '/encounter', 'encounter'],
    ['/auction', '/auction', 'auction'],
    ['/achievement', '/achievement', 'achievement'],
    ['/banlist', '/banlist', 'banlist'],
    ['/playermap', '/playermap', 'playermap'],
    // 大小写、尾斜杠、查询串、hash 都不影响页面键
    ['/Ranking/', '/ranking', 'ranking'],
    ['/ranking?board=gold', '/ranking', 'ranking'],
    ['/ranking#top', '/ranking', 'ranking'],
    ['/character/Arthas', '/character/arthas', 'character'],
    ['/character/%E7%94%B2', '/character/甲', 'character'],
    ['/WIDGET/Online', '/widget/online', 'widget'],
    // 未知单段、多出层级、非法角色名一律归 /other
    ['/unknown', '/other', 'other'],
    ['/character/', '/other', 'other'],
    ['/character/a%ZZ', '/other', 'other'],
    ['/character/with%20space', '/other', 'other'],
    ['/character/a/b', '/other', 'other'],
    [`/character/${'a'.repeat(65)}`, '/other', 'other'],
    ['/widget/foo', '/other', 'other'],
    ['/widget/online/x', '/other', 'other'],
    ['/a/b', '/other', 'other'],
  ])('当路径为 %s 时应归一为 %s(%s)', (raw, page, feature) => {
    expect(normalizeBeaconPath(raw)).toEqual({ page, feature });
  });
});

describe('beijingDayKey', () => {
  it.each([
    ['2026-12-21T00:00:00Z', '2026-12-21'],
    ['2026-12-21T15:59:59Z', '2026-12-21'],
    ['2026-12-21T16:00:00Z', '2026-12-22'],
    ['2026-12-31T16:30:00Z', '2027-01-01'],
  ])('当 UTC 时刻为 %s 时应落在北京自然日 %s', (iso, day) => {
    expect(beijingDayKey(new Date(iso))).toBe(day);
  });
});

describe('buildBusinessHour', () => {
  const hour = new Date('2026-12-21T09:00:00Z');

  it('当页面与功能都为空时应返回 null(导出跳过)', () => {
    expect(buildBusinessHour(hour, hour.getTime(), {}, {})).toBeNull();
  });

  it('当有数据时应按 pv 降序、pv 为页面之和、空搜索词数组', () => {
    const built = buildBusinessHour(
      hour,
      new Date('2026-12-21T10:00:00Z').getTime(),
      { '/ranking': '5', '/character/arthas': '3', '/character/bob': '5' },
      { ranking: '5', character: '8' },
    );
    expect(built).toEqual({
      hour: '2026-12-21T09:00:00.000Z',
      partial: false,
      pv: 13,
      pages: [
        { page: '/character/bob', pv: 5 },
        { page: '/ranking', pv: 5 },
        { page: '/character/arthas', pv: 3 },
      ],
      features: [
        { feature: 'character', pv: 8 },
        { feature: 'ranking', pv: 5 },
      ],
      terms: [],
    });
  });

  it('当小时等于当前小时时应标记 partial', () => {
    const built = buildBusinessHour(hour, hour.getTime(), { '/ranking': '1' }, { ranking: '1' });
    expect(built?.partial).toBe(true);
  });
});

describe('buildBusinessDay', () => {
  it('当 PV 与 UV 都缺失或为 0 时应返回 null', () => {
    expect(buildBusinessDay('2026-12-21', null, null)).toBeNull();
    expect(buildBusinessDay('2026-12-21', '0', 0)).toBeNull();
  });

  it('当只有 UV 有值时也应输出该日', () => {
    expect(buildBusinessDay('2026-12-21', '0', 2)).toEqual({ day: '2026-12-21', pv: 0, uv: 2 });
  });

  it('当 PV 与 UV 都有值时应转成数字输出', () => {
    expect(buildBusinessDay('2026-12-21', '7', 3)).toEqual({ day: '2026-12-21', pv: 7, uv: 3 });
  });
});

describe('isBotUserAgent', () => {
  it.each([
    [undefined, false],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36', false],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Firefox/130.0', false],
    ['Googlebot/2.1 (+http://www.google.com/bot.html)', true],
    ['Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)', true],
    ['Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0.0.0', true],
    ['python-requests/2.31.0', true],
    ['curl/8.4.0', true],
  ])('当 UA 为 %s 时应判定爬虫 = %s', (ua, expected) => {
    expect(isBotUserAgent(ua)).toBe(expected);
  });
});

describe('verifyTrafficToken', () => {
  it('当令牌正确时应通过,错误或空串应拒绝', () => {
    expect(isTrafficEnabled()).toBe(true);
    expect(verifyTrafficToken(TOKEN)).toBe(true);
    expect(verifyTrafficToken(`${TOKEN}x`)).toBe(false);
    expect(verifyTrafficToken('')).toBe(false);
  });
});

describe('recordPageView', () => {
  it('当 Redis 未配置时应解析为 false 且不抛错', async () => {
    await expect(recordPageView({ path: '/ranking', ip: '127.0.0.1' })).resolves.toBe(false);
  });
});
