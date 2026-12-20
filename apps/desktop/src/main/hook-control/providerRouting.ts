import type { HookProvider, TaskDispatchPayload } from '@cindy/slack-hook-protocol';

/** Shared lane classification for dispatch, archive and background results. */
export function providerForExternalKey(externalKey: string): HookProvider | null {
  if (externalKey.startsWith('telegram:')) return 'telegram';
  if (externalKey.startsWith('x:')) return 'x';
  if (externalKey.startsWith('feishu:')) return feishuLaneIdentityOf(externalKey) ? 'feishu' : null;
  if (externalKey.startsWith('discord:')) return discordLaneIdentityOf(externalKey) ? 'discord' : null;
  if (
    externalKey.startsWith('slack:') ||
    externalKey.startsWith('team-slack:') ||
    // Pre-prefix Slack channel and DM lanes remain supported.
    /^[A-Z][A-Z0-9]*:[A-Z][A-Z0-9]*:\d+(?:\.\d+)?$/.test(externalKey) ||
    /^dm:(?:[A-Z][A-Z0-9]*:){1,2}g\d+$/.test(externalKey)
  ) return 'slack';
  return null;
}

export function feishuLaneIdentityOf(externalKey: string): { appId: string; openId: string } | null {
  const parts = externalKey.split(':');
  if (parts[0] !== 'feishu' || !/^g\d+$/.test(parts[parts.length - 1] ?? '')) return null;
  const fields = parts.slice(2, -1);
  const expected = parts[1] === 'dm' ? 2 : parts[1] === 'topic' ? 4 : 0;
  if (expected === 0 || fields.length !== expected || fields.some((field) => field.length === 0)) {
    return null;
  }
  return { appId: fields[0]!, openId: fields[expected - 1]! };
}

export function discordLaneIdentityOf(externalKey: string): { appId: string; userId: string } | null {
  const parts = externalKey.split(':');
  if (parts[0] !== 'discord' || !/^g\d+$/.test(parts[parts.length - 1] ?? '')) return null;
  const fields = parts.slice(2, -1);
  const expected = parts[1] === 'dm' ? 2 : parts[1] === 'ch' ? 3 : 0;
  if (expected === 0 || fields.length !== expected || fields.some((field) => !/^\d+$/.test(field))) {
    return null;
  }
  return { appId: fields[0]!, userId: fields[expected - 1]! };
}

/** Missing source is legacy Slack only; explicit source must agree with the key. */
export function providerForTaskDispatch(
  payload: Pick<TaskDispatchPayload, 'externalKey' | 'source'>,
): HookProvider | null {
  const provider = providerForExternalKey(payload.externalKey);
  const source = payload.source?.im;
  if (source === undefined) return provider === 'slack' ? provider : null;
  return source === provider ? provider : null;
}
