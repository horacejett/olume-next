import type { FeishuIM } from '@cindy/im';

import { safeImAvatarUrl } from '../../../shared/imChatSettings.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../../appSessionState.js';
import type { ImChatEntry } from '../shared/chatSources.js';

export { safeImAvatarUrl };
export type { ImChatEntry };

const GROUP_LIST_CACHE_MS = 30_000;
const GROUP_LIST_MAX_PAGES = 10;
const GROUP_LIST_PAGE_SIZE = 100;

type GroupListPorts = Pick<FeishuIM, 'callApi'>;

let cache: { owner: string; im: GroupListPorts; botAppId: string; at: number; groups: ImChatEntry[] } | null = null;
let inflight: { owner: string; im: GroupListPorts; botAppId: string; promise: Promise<ImChatEntry[]> } | null = null;

function assertCurrent(owner: string): void {
  if (isAppSessionBoundaryPending() || owner !== activeOwnerScopeKey()) throw new Error('IM_ACCOUNT_CHANGED');
}

async function fetchBotGroups(im: GroupListPorts, owner: string): Promise<ImChatEntry[]> {
  const groups: ImChatEntry[] = [];
  let pageToken: string | null = null;
  for (let page = 0; page < GROUP_LIST_MAX_PAGES; page += 1) {
    const res = await im.callApi({
      method: 'GET',
      path: '/open-apis/im/v1/chats',
      params: {
        page_size: String(GROUP_LIST_PAGE_SIZE),
        ...(pageToken ? { page_token: pageToken } : {}),
      },
    });
    assertCurrent(owner);
    const data = (res.data ?? {}) as {
      items?: Array<{ chat_id?: unknown; name?: unknown; avatar?: unknown }>;
      has_more?: unknown;
      page_token?: unknown;
    };
    for (const item of data.items ?? []) {
      if (typeof item.chat_id !== 'string' || !item.chat_id.startsWith('oc_')) continue;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : null;
      groups.push({ chatId: item.chat_id, name, avatarUrl: safeImAvatarUrl(item.avatar), kind: 'group' });
    }
    if (data.has_more !== true || typeof data.page_token !== 'string' || !data.page_token) break;
    pageToken = data.page_token;
  }
  return groups;
}

export async function feishuBotGroups(im: GroupListPorts, botAppId: string, refresh = false): Promise<ImChatEntry[]> {
  const owner = activeOwnerScopeKey();
  assertCurrent(owner);
  if (!refresh && cache && cache.owner === owner && cache.im === im && cache.botAppId === botAppId && Date.now() - cache.at < GROUP_LIST_CACHE_MS) {
    return cache.groups;
  }
  if (inflight && inflight.owner === owner && inflight.im === im && inflight.botAppId === botAppId) return inflight.promise;
  const promise = fetchBotGroups(im, owner).then((groups) => {
    assertCurrent(owner);
    if (inflight?.promise === promise) cache = { owner, im, botAppId, at: Date.now(), groups };
    return groups;
  });
  inflight = { owner, im, botAppId, promise };
  try {
    return await promise;
  } finally {
    if (inflight?.promise === promise) inflight = null;
  }
}

export function cachedFeishuGroupAvatar(botAppId: string, chatId: string): string | null {
  if (isAppSessionBoundaryPending() || cache?.owner !== activeOwnerScopeKey()) return null;
  return cache.botAppId === botAppId ? cache.groups.find((group) => group.chatId === chatId)?.avatarUrl ?? null : null;
}

export function clearFeishuGroupList(im: GroupListPorts): void {
  if (cache?.im === im) cache = null;
  if (inflight?.im === im) inflight = null;
}

export const __testing = {
  resetCache(): void {
    cache = null;
    inflight = null;
  },
};
