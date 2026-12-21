import {
  pluginEventSubscriptions,
  type PluginEventSubscription,
  type RoutineEngine,
  type RoutineState,
  type SchedulePluginEventSource,
} from '@cindy/maker-scheduler';

// 冻结版将事件保存在 Routine 而非 Webhook Schedule。只投影订阅，不传伙伴、任务内容或执行记录。
function activeSubscriptions(state: RoutineState) {
  const paused = new Set(state.pausedBotIds);
  const sources: SchedulePluginEventSource[] = [];
  for (const routine of state.routines) {
    if (!routine.enabled || paused.has(routine.botId)) continue;
    for (const trigger of routine.triggers) {
      if (trigger.kind !== 'event' || !trigger.sourceId.startsWith('plugin:')) continue;
      sources.push({
        plugin: trigger.sourceId.slice('plugin:'.length),
        events: [trigger.eventType],
        filters: trigger.filters,
      });
    }
  }
  return pluginEventSubscriptions([{ status: 'active', webhookTrigger: { source: { preset: 'plugin', sources } } }]);
}

type Listener = (plugin: string, subscriptions: PluginEventSubscription[]) => void;
const detailListeners = new Set<Listener>();
const engines = new WeakMap<RoutineEngine, ReturnType<typeof createPluginEvents>>();

export function onPluginEventSubscriptionsChanged(listener: Listener): () => void {
  detailListeners.add(listener);
  return () => detailListeners.delete(listener);
}

/** 更换账号、重建引擎时不共用缓存、限流或旧订阅。 */
export function pluginEventsFor(engine: RoutineEngine) {
  let events = engines.get(engine);
  if (!events) {
    events = createPluginEvents();
    engines.set(engine, events);
  }
  return events;
}

function createPluginEvents() {
  let subscriptionDetails = new Map<string, PluginEventSubscription[]>();

  function pluginEventSubscriptionsFor(plugin: string): PluginEventSubscription[] {
    return (subscriptionDetails.get(plugin) ?? []).map((item) => ({
      ...(item.events ? { events: [...item.events] } : {}),
      ...(item.filters ? { filters: item.filters.map((filter) => ({ ...filter })) } : {}),
    }));
  }

  return {
    pluginEventSubscriptionsFor,
    committed(state: RoutineState, notify: boolean) {
      const previous = subscriptionDetails;
      const next = activeSubscriptions(state);
      subscriptionDetails = next;
      if (!notify) return;
      for (const plugin of new Set([...previous.keys(), ...next.keys()])) {
        if (JSON.stringify(previous.get(plugin) ?? []) === JSON.stringify(next.get(plugin) ?? [])) continue;
        const copy = pluginEventSubscriptionsFor(plugin);
        for (const listener of detailListeners) listener(plugin, copy);
      }
    },
  };
}
