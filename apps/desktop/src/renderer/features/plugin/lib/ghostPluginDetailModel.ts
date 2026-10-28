import { BRAND_NAME } from '@cindy/maker-shared/branding';
/**
 * Pure description helpers for the Plugin detail page.
 *
 * Permission presentation intentionally consumes the shared Ghost permission items directly.
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

/** 保留完整说明；仅服务方的默认产品名跟随本地展示品牌。 */
export function ghostPluginSummary(description: string | null | undefined, fallback: string, author?: string | null): string {
  // 只适配服务方默认产品说明，原始 manifest 和作者归属保持不变。
  const source = description ?? '';
  const display = author === 'Cindy' ? source.replace(/\bCindy\b/g, BRAND_NAME) : source;
  const normalized = display.replace(/\s+/g, ' ').trim();
  return normalized || fallback;
}
