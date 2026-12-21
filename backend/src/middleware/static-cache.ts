import path from 'path';
import type { Response } from 'express';

/**
 * Vite 产物文件名带 8 位内容哈希（name-<hash>.ext），内容变则名变，可以安全地长缓存；
 * public/ 原样拷贝进 assets/ 的 icons / maps / playermap 没有哈希，只能走默认 max-age=0 + ETag 协商。
 * 哈希长度被改时匹配失败 → 退回协商缓存而不是误缓存。
 */
const HASHED_ASSET_RE = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;

export function isHashedAsset(filePath: string): boolean {
  return HASHED_ASSET_RE.test(path.basename(filePath));
}

/** express.static 的 setHeaders 钩子：先于 send 的默认 Cache-Control 执行，已设置时默认值不覆盖 */
export function setAssetCacheHeaders(res: Response, filePath: string): void {
  if (isHashedAsset(filePath)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
}
