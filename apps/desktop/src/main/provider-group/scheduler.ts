/**
 * 组策略：新任务选哪台组内电脑(docs/product-rules/provider-groups.md §5)。纯函数，不读任何状态。
 */
import type { ProviderGroupStrategy } from '../../shared/providerGroup.js';

import { routeSchedulingCandidates, type SchedulableMember, type PickOptions } from '../model-groups/routeScheduler.js';
export * from '../model-groups/routeScheduler.js';

// 兼容旧供应商组的策略名和权重抽签，候选额度与显式并发上限沿用统一调度器。
export function pickProviderGroupMember(
  members: readonly SchedulableMember[],
  strategy: ProviderGroupStrategy,
  options: PickOptions & { random?: () => number } = {},
): string | null {
  const candidates = routeSchedulingCandidates(members, 'expiring', options);
  if (candidates.length === 0) return null;
  switch (strategy) {
    case 'order':
      return candidates[0].key;
    case 'round': {
      const lastIndex = options.lastPicked ? members.findIndex((m) => m.key === options.lastPicked) : -1;
      const next = candidates.find((m) => members.indexOf(m) > lastIndex) ?? candidates[0];
      return next.key;
    }
    case 'weight': {
      const total = candidates.reduce((sum, m) => sum + Math.max(1, m.weight), 0);
      let point = (options.random ?? Math.random)() * total;
      for (const member of candidates) {
        point -= Math.max(1, member.weight);
        if (point < 0) return member.key;
      }
      return candidates[candidates.length - 1].key;
    }
    // 旧的「用量均衡」(usage)：配额排序已对所有策略生效，剩下的按最少占用挑。
    case 'usage':
    case 'least':
    default:
      return leastBusy(candidates).key;
  }
}

/** 正在运行最少的一台；相同时按组里的顺序。 */
function leastBusy(members: readonly SchedulableMember[]): SchedulableMember {
  return members.reduce((best, m) => (m.running < best.running ? m : best));
}
