import path from 'path';
import { isHashedAsset, setAssetCacheHeaders } from '../../../src/middleware/static-cache';

describe('isHashedAsset', () => {
  it.each([
    ['/app/dist/public/assets/index-DSXl2mCv.js', true],
    ['/app/dist/public/assets/vendor-react-C0GYXsmK.js', true],
    ['/app/dist/public/assets/index-zDvwsjM5.css', true],
    ['assets/CharacterPage-BE2cgS5_.js', true],
  ])('Vite 产物 %s 带内容哈希', (file, expected) => {
    expect(isHashedAsset(file)).toBe(expected);
  });

  it.each([
    ['/app/dist/public/assets/icons/class/hd5.png', false],
    ['/app/dist/public/assets/maps/Azeroth.png', false],
    ['/app/dist/public/assets/UI-Achievement-Shields.png', false],
    ['/app/dist/public/logo.svg', false],
    ['/app/dist/public/assets/index.js', false],
  ])('无哈希文件 %s 不长缓存', (file, expected) => {
    expect(isHashedAsset(file)).toBe(expected);
  });
});

describe('setAssetCacheHeaders', () => {
  it('哈希产物设置一年 immutable', () => {
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => { headers[k] = v; } } as never;
    setAssetCacheHeaders(res, path.join('public', 'assets', 'index-DSXl2mCv.js'));
    expect(headers['Cache-Control']).toBe('public, max-age=31536000, immutable');
  });

  it('无哈希文件不设置 Cache-Control（保留 express.static 默认协商缓存）', () => {
    const headers: Record<string, string> = {};
    const res = { setHeader: (k: string, v: string) => { headers[k] = v; } } as never;
    setAssetCacheHeaders(res, path.join('public', 'assets', 'icons', 'hd5.png'));
    expect(headers['Cache-Control']).toBeUndefined();
  });
});
