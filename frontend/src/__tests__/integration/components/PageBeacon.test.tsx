import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PageBeacon } from '@/shared/components/PageBeacon';

/**
 * PageBeacon:路由变化时上报一次页面访问;
 * 同一路径重复导航、`/`(纯重定向)都不发请求。
 */

const fetchMock = vi.fn();

function Jump({ to }: { to: string }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to)}>jump</button>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PageBeacon />
      <Routes>
        <Route path="*" element={<Jump to="/ranking" />} />
      </Routes>
    </MemoryRouter>,
  );
}

function beaconBodies(): unknown[] {
  return fetchMock.mock.calls.map(([, init]) => JSON.parse((init as RequestInit).body as string));
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('PageBeacon', () => {
  it('当挂载在角色页时应上报该路径一次', async () => {
    renderAt('/character/Arthas');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(beaconBodies()).toEqual([{ type: 'page', path: '/character/Arthas' }]);
  });

  it('当导航到同一路径时不应重复上报', async () => {
    const { getByRole } = renderAt('/ranking');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(getByRole('button', { name: 'jump' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('当导航到新路径时应再上报一次', async () => {
    const { getByRole } = renderAt('/character/Arthas');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.click(getByRole('button', { name: 'jump' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(beaconBodies()).toEqual([
      { type: 'page', path: '/character/Arthas' },
      { type: 'page', path: '/ranking' },
    ]);
  });

  it('当路径是 /(纯重定向到 /ranking)时不应上报', async () => {
    renderAt('/');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
