import { describe, it, expect, vi, afterEach } from 'vitest';

// ICON_CDN_BASE 在模块加载时求值，覆盖 env 后必须重新导入才能生效
async function loadIconUrl(baseUrl?: string): Promise<(icon?: string | null) => string | null> {
  vi.resetModules();
  vi.stubEnv('VITE_ICON_BASE_URL', baseUrl ?? '');
  const mod = await import('@/shared/constants/external');
  return mod.iconUrl;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('iconUrl', () => {
  it('当未配置 VITE_ICON_BASE_URL 时应默认 wowdb 资产 CDN', async () => {
    const iconUrl = await loadIconUrl();
    expect(iconUrl('inv_sword_39')).toBe('https://assets.lokta.cn/wowdb/icons/inv_sword_39.webp');
  });

  it('当图标名含大写时应转小写并以 .webp 结尾', async () => {
    const iconUrl = await loadIconUrl();
    expect(iconUrl('INV_Sword_39')).toBe('https://assets.lokta.cn/wowdb/icons/inv_sword_39.webp');
    expect(iconUrl('Spell_Ice_Lament')).toBe('https://assets.lokta.cn/wowdb/icons/spell_ice_lament.webp');
  });

  it('当配置了 VITE_ICON_BASE_URL（含尾部斜杠）时应以它为基址且不产生双斜杠', async () => {
    const iconUrl = await loadIconUrl('https://cdn.example.com/icons/');
    expect(iconUrl('INV_Sword_39')).toBe('https://cdn.example.com/icons/inv_sword_39.webp');
  });

  it('当图标名为空、null 或 undefined 时应返回 null', async () => {
    const iconUrl = await loadIconUrl();
    expect(iconUrl('')).toBeNull();
    expect(iconUrl(null)).toBeNull();
    expect(iconUrl(undefined)).toBeNull();
  });
});
