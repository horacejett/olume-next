import { z } from "zod";
import type { MarketState } from "./state.ts";

/** 公开标签沿用 v0.1.166 的固定词表；all 是浏览筛选项。 */
const pluginMarketCategories = [
  'all', 'productivity', 'communication', 'creative', 'knowledge', 'development', 'assistant', 'lifestyle', 'other',
] as const;
export const marketCategory = z.enum(pluginMarketCategories).exclude(["all"]);
export const marketCategoryAction = "listing.category";
type MarketCategory = z.infer<typeof marketCategory>;

// 状态每次原子写入后替换。复用分类索引，避免为每条目录项扫描审核历史。
const categoriesByState = new WeakMap<MarketState, Map<string, MarketCategory>>();

export function listedMarketCategory(state: MarketState, releaseId: string) {
  let categories = categoriesByState.get(state);
  if (!categories) {
    categories = new Map();
    for (const entry of state.audit) {
      if (entry.action !== marketCategoryAction || !entry.releaseId) continue;
      const category = marketCategory.safeParse(entry.reason);
      if (category.success) categories.set(entry.releaseId, category.data);
    }
    categoriesByState.set(state, categories);
  }
  return categories.get(releaseId);
}
