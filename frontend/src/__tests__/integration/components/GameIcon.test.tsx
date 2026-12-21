import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GameIcon } from '@/shared/components/GameIcon';

describe('GameIcon', () => {
  it('当传入图标名时应渲染指向 wowdb 资产 CDN 的小写 webp 图片', () => {
    render(<GameIcon icon="INV_Sword_39" alt="雷霆之怒" className="h-10 w-10" />);
    const img = screen.getByAltText('雷霆之怒');
    expect(img).toHaveAttribute('src', 'https://assets.lokta.cn/wowdb/icons/inv_sword_39.webp');
    expect(img).toHaveClass('h-10', 'w-10');
    expect(img).toHaveAttribute('loading', 'lazy');
  });

  it('当图标加载失败时应直接隐藏而不是切换到回退源', () => {
    // 无 alt 的图不暴露 img 角色，直接查节点
    const { container } = render(<GameIcon icon="achievement_boss_archimonde" />);
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(img).toHaveStyle({ display: 'none' });
    expect(img).toHaveAttribute('src', 'https://assets.lokta.cn/wowdb/icons/achievement_boss_archimonde.webp');
  });

  it('当图标名为空时不渲染任何节点', () => {
    const { container } = render(<GameIcon icon="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
