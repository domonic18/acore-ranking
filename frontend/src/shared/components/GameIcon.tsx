import { iconUrl } from '@/shared/constants/external';

interface GameIconProps {
  icon: string | null | undefined;
  alt?: string;
  title?: string;
  className?: string;
}

/** CDN 缺图（wowdb 源站本身缺的少量成就图标、脏数据图标名）时直接隐藏，保留外层品质色边框占位 */
export function GameIcon({ icon, alt = '', title, className }: GameIconProps) {
  const src = iconUrl(icon);
  if (!src) return null;
  return (
    <img
      src={src}
      alt={alt}
      title={title}
      className={className}
      loading="lazy"
      onError={(e) => {
        e.currentTarget.style.display = 'none';
      }}
    />
  );
}
