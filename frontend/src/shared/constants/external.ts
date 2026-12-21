/**
 * 游戏图标统一走 wowdb 资产 CDN：wowdb-sync 产出的小写 `<name>.webp`，与 db.lokta.cn 同一份（一年 immutable）。
 * 后端透出的图标名大小写不固定（ItemDisplayInfo / SpellIcon 映射原样），这里统一转小写。
 */
const ICON_CDN_BASE = (import.meta.env.VITE_ICON_BASE_URL || 'https://assets.lokta.cn/wowdb/icons').replace(
  /\/+$/,
  '',
);

export function iconUrl(icon: string | null | undefined): string | null {
  const name = icon?.toLowerCase();
  return name ? `${ICON_CDN_BASE}/${encodeURIComponent(name)}.webp` : null;
}

export const WOWDB_BASE_URL = 'https://db.lokta.cn';

export const wowdbItemUrl = (itemEntry: number): string => `${WOWDB_BASE_URL}/item/${itemEntry}`;
