import { afterEach, describe, expect, it, vi } from 'vitest';

import { sendPageBeacon, shouldTrackPage } from '@/shared/lib/beacon';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('shouldTrackPage', () => {
  it('当路径是真实页面时应计入,/ 只是重定向不计入', () => {
    expect(shouldTrackPage('/ranking')).toBe(true);
    expect(shouldTrackPage('/character/Arthas')).toBe(true);
    expect(shouldTrackPage('/widget/online')).toBe(true);
    expect(shouldTrackPage('/')).toBe(false);
  });

  it('当 navigator.webdriver 为真(headless 自动化)时应不计入', () => {
    Object.defineProperty(navigator, 'webdriver', { value: true, configurable: true });
    expect(shouldTrackPage('/ranking')).toBe(false);
    Object.defineProperty(navigator, 'webdriver', { value: false, configurable: true });
    expect(shouldTrackPage('/ranking')).toBe(true);
  });
});

describe('sendPageBeacon', () => {
  it('当发送页面埋点时应同源 POST keepalive 的 JSON 载荷', () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    sendPageBeacon('/character/Arthas');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/internal/traffic/beacon');
    expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'same-origin' });
    expect(JSON.parse(init.body as string)).toEqual({ type: 'page', path: '/character/Arthas' });
  });

  it('当请求失败时应静默吞掉,不产生未处理的拒绝', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    expect(() => sendPageBeacon('/ranking')).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
