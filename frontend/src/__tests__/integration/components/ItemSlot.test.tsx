import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ItemSlot } from '@/features/character/components/ItemSlot';
import { iconUrl } from '@/shared/constants/external';
import type { CharacterItem } from '@/features/character/types';

const item: CharacterItem = {
  item_guid: 1,
  slot: 15,
  item_entry: 19019,
  display_id: 36450,
  name: '雷霆之怒，逐风者的祝福之剑',
  quality: 5,
  icon: 'INV_Sword_39',
};

describe('ItemSlot', () => {
  it('当槽位有装备时应渲染为 wowdb 物品链接并带 data-wowdb 浮窗锚点', () => {
    render(<ItemSlot slot={15} item={item} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://db.lokta.cn/item/19019');
    expect(link).toHaveAttribute('data-wowdb', 'item=19019');
    expect(link).toHaveAttribute('target', '_blank');
    // rel 只做新窗口安全隔离，不再承载 aowow 的 item= 标记
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // 浮窗负责展示名称，锚点不再带原生 title
    expect(link).not.toHaveAttribute('title');
    expect(screen.getByAltText(item.name)).toHaveAttribute('src', iconUrl('INV_Sword_39'));
  });

  it('当槽位为空时应只渲染槽位名占位而不渲染链接', () => {
    render(<ItemSlot slot={0} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('头部')).toBeInTheDocument();
  });
});
