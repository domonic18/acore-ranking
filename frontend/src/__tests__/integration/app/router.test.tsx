import { act, render, screen, waitFor } from '@testing-library/react';
import { RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Providers } from '@/app/providers';

vi.mock('@/pages/RankingPage', () => ({ default: () => <div>ranking-page-stub</div> }));
vi.mock('@/pages/CharacterPage', () => ({ default: () => <div>character-page-stub</div> }));
vi.mock('@/pages/AchievementPage', () => ({ default: () => <div>achievement-page-stub</div> }));
vi.mock('@/pages/OnlineWidgetPage', () => ({ default: () => <div>widget-page-stub</div> }));

import { router } from '@/app/router';

/**
 * 路由表的无路径布局层挂着 PageBeacon:
 * 必须覆盖 App 布局内的路由,也覆盖 App 布局之外的独立页(/achievement、/widget/online)。
 */

const fetchMock = vi.fn();

/** 打开一个路径,等页面渲染完,返回这次访问新产生的埋点载荷 */
async function visit(path: string, stub: string): Promise<{ type: string; path: string }[]> {
  const before = fetchMock.mock.calls.length;
  await act(() => router.navigate(path));
  const view = render(
    <Providers>
      <RouterProvider router={router} />
    </Providers>,
  );
  await screen.findByText(stub);
  await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before));
  const bodies = fetchMock.mock.calls
    .slice(before)
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));
  view.unmount();
  return bodies;
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('router × PageBeacon', () => {
  it('当打开 /(重定向到 /ranking)时应只上报 /ranking 一次', async () => {
    expect(await visit('/', 'ranking-page-stub')).toEqual([{ type: 'page', path: '/ranking' }]);
  });

  it('当打开 App 布局内的角色页时应上报', async () => {
    expect(await visit('/character/Arthas', 'character-page-stub')).toEqual([
      { type: 'page', path: '/character/Arthas' },
    ]);
  });

  it('当打开 App 布局之外的独立页时也应上报', async () => {
    expect(await visit('/achievement', 'achievement-page-stub')).toEqual([
      { type: 'page', path: '/achievement' },
    ]);
    expect(await visit('/widget/online', 'widget-page-stub')).toEqual([
      { type: 'page', path: '/widget/online' },
    ]);
  });
});
