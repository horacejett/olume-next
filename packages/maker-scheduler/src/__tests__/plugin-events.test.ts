import { describe, expect, it } from 'vitest';
import { pluginEventSubscriptions, subscribedEventPlugins } from '../plugin-events.js';

describe('插件订阅', () => {
  it('lists plugins chosen by active, unexpired automations only', () => {
    const trigger = (plugin: string) => ({ source: { preset: 'plugin', sources: [{ plugin }] } });
    expect([...subscribedEventPlugins([
      { status: 'active', webhookTrigger: trigger('public/chat') },
      { status: 'paused', webhookTrigger: trigger('public/paused') },
      { status: 'active', expireAt: 1, webhookTrigger: trigger('public/expired') },
      { status: 'active', webhookTrigger: { source: { preset: 'github-app' } } },
    ], 100)]).toEqual(['public/chat']);
  });

  it('gives each plugin the de-duplicated event types and conditions it is watched for, nothing else', () => {
    const trigger = (sources: unknown[]) => ({ source: { preset: 'plugin', sources } }) as never;
    const project = { field: 'project', operator: 'equals' as const, value: 'group/app' };
    const iid = { field: 'iid', operator: 'equals' as const, value: '7' };
    const result = pluginEventSubscriptions([
      { status: 'active', webhookTrigger: trigger([{ plugin: 'gitlab', events: ['mr.merged', 'mr.opened'], filters: [project, iid] }]) },
      { status: 'active', webhookTrigger: trigger([{ plugin: 'gitlab', events: ['mr.opened', 'mr.merged'], filters: [iid, project] }]) },
      { status: 'active', webhookTrigger: trigger([{ plugin: 'gitlab' }, { plugin: 'chat', filters: [project] }]) },
      { status: 'paused', webhookTrigger: trigger([{ plugin: 'gitlab', events: ['issue.closed'] }]) },
    ], 100);
    expect(Object.fromEntries(result)).toEqual({
      gitlab: [{ events: ['mr.merged', 'mr.opened'], filters: [iid, project] }, {}],
      chat: [{ filters: [project] }],
    });
  });
});
