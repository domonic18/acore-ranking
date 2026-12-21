import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { GameIcon } from '@/shared/components/GameIcon';
import { iconUrl } from '@/shared/constants/external';

// 基址可能被 VITE_ICON_BASE_URL 覆盖（CI 与本地不同），域名断言放在 icon-url.test.ts；这里只验组件按 iconUrl() 透传
describe('GameIcon', () => {
  it('当传入图标名时应渲染 iconUrl() 给出的 webp 图片', () => {
    render(<GameIcon icon="INV_Sword_39" alt="雷霆之怒" className="h-10 w-10" />);
    const img = screen.getByAltText('雷霆之怒');
    expect(img).toHaveAttribute('src', iconUrl('INV_Sword_39'));
    expect(img.getAttribute('src')).toMatch(/\/inv_sword_39\.webp$/);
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
    expect(img).toHaveAttribute('src', iconUrl('achievement_boss_archimonde'));
  });

  it('当图标名为空时不渲染任何节点', () => {
    const { container } = render(<GameIcon icon="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
