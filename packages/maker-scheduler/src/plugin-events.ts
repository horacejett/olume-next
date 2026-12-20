// Cindy v0.1.192：插件宿主订阅合同。沿用桌面现有的 Routine 引擎负责持久化和事件执行。
export const PLUGIN_EVENT_FILTER_OPERATORS = ['equals', 'contains', 'not-equals'] as const;
export type PluginEventFilterOperator = (typeof PLUGIN_EVENT_FILTER_OPERATORS)[number];

export interface SchedulePluginEventFilter {
  field: string;
  operator: PluginEventFilterOperator;
  value: string;
}

export interface SchedulePluginEventSource {
  plugin: string;
  events?: string[];
  filters?: SchedulePluginEventFilter[];
}

type SubscribingSchedule = {
  status: string;
  expireAt?: number;
  webhookTrigger?: { source?: { preset: string; sources?: readonly SchedulePluginEventSource[] } };
};

export interface PluginEventSubscription {
  events?: string[];
  filters?: SchedulePluginEventFilter[];
}

export const PLUGIN_EVENT_SUBSCRIPTIONS_PER_PLUGIN = 200;

export function pluginEventSubscriptions(schedules: readonly SubscribingSchedule[], now = Date.now()): Map<string, PluginEventSubscription[]> {
  const result = new Map<string, PluginEventSubscription[]>();
  const seen = new Map<string, Set<string>>();
  for (const schedule of schedules) {
    const source = schedule.webhookTrigger?.source;
    if (schedule.status !== 'active' || (schedule.expireAt !== undefined && schedule.expireAt <= now)) continue;
    if (source?.preset !== 'plugin') continue;
    for (const item of source.sources ?? []) {
      const list = result.get(item.plugin) ?? [];
      const keys = seen.get(item.plugin) ?? new Set<string>();
      result.set(item.plugin, list);
      seen.set(item.plugin, keys);
      const events = [...new Set(item.events ?? [])].sort();
      const filters = (item.filters ?? []).map((filter) => ({ field: filter.field, operator: filter.operator, value: filter.value }))
        .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
      const key = JSON.stringify([events, filters]);
      if (keys.has(key) || list.length >= PLUGIN_EVENT_SUBSCRIPTIONS_PER_PLUGIN) continue;
      keys.add(key);
      list.push({ ...(events.length ? { events } : {}), ...(filters.length ? { filters } : {}) });
    }
  }
  return result;
}

export function subscribedEventPlugins(schedules: readonly SubscribingSchedule[], now = Date.now()): Set<string> {
  return new Set(pluginEventSubscriptions(schedules, now).keys());
}
