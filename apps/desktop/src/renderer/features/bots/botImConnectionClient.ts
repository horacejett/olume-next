/**
 * Renderer 侧「伙伴自有 IM 机器人连接」的读写入口(伙伴设置「消息平台」页)。
 *
 * 同一份 `botImConnection.list()` 投影 + `botImConnection:changed` 广播: 添加、移除与
 * 传输层状态变化都走广播刷新。线上类型与语义见 shared/botImConnection.ts。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { BOT_IM_DISCORD_ACCESS_VERSION } from '../../../shared/botImConnection';
import { DiscordChannelAccessUnsupportedError, type DiscordChannelAccessSource } from '@/hooks/useDiscordChannelAccess';
import type {
  BotImDiscordChannelsPayload,
  BotImAdoptablePersonalBotsPayload,
  BotImAdoptPersonalBotInput,
  BotImConnectionAddInput,
  BotImConnectionAddResult,
  BotImConnectionGroupsPayload,
  BotImConnectionLanesPayload,
  BotImConnectionListPayload,
  BotImConnectionRemoveResult,
  BotImGroupActivationMode,
  BotImPluginBindInput,
  FeishuReplySettingInput,
} from '../../../shared/botImConnection';

export type BotImConnectionApi = Window['electronAPI']['botImConnection'] & {
  bindPlugin?: (input: BotImPluginBindInput) => Promise<BotImConnectionListPayload>;
};

export function botImConnectionApi(): BotImConnectionApi | null {
  // 副窗口 / 旧 preload 没有这个命名空间时整块功能静默隐藏, 不抛错。
  const api = (window as { electronAPI?: Partial<Window['electronAPI']> }).electronAPI
    ?.botImConnection;
  return api && typeof api.list === 'function' ? api : null;
}

export function useBotImConnections(api: BotImConnectionApi | null = botImConnectionApi(), scope: unknown = null, refreshKey?: unknown): {
  payload: BotImConnectionListPayload | null;
  loading: boolean;
  apply: (next: BotImConnectionListPayload) => void;
} {
  const [payload, setPayload] = useState<BotImConnectionListPayload | null>(null);
  const [loading, setLoading] = useState(() => api !== null);
  const apiRef = useRef(api);
  const previousScope = useRef(scope);
  const revision = useRef(0);
  apiRef.current = api;
  const apply = useCallback((next: BotImConnectionListPayload) => {
    revision.current += 1;
    setPayload(next);
  }, []);

  useEffect(() => {
    const api = apiRef.current;
    if (previousScope.current !== scope) {
      previousScope.current = scope;
      setPayload(null);
      setLoading(api !== null);
    }
    if (!api) return;
    let cancelled = false;
    const requestedRevision = revision.current;
    const unsubscribe = api.onChanged((next) => {
      if (!cancelled) apply(next);
    });
    void api
      .list()
      .then((next) => {
        if (!cancelled && requestedRevision === revision.current) apply(next);
      })
      .catch(() => {
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [scope, refreshKey, apply]);

  return { payload, loading, apply };
}

export function botImConnectionFeishuReplySupported(api: BotImConnectionApi | null): boolean {
  return !!api && typeof api.setFeishuReplySetting === 'function';
}

export function setBotImConnectionFeishuReplySetting(
  api: BotImConnectionApi | null,
  input: FeishuReplySettingInput,
): Promise<BotImConnectionListPayload> {
  if (!api?.setFeishuReplySetting) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.setFeishuReplySetting(input);
}

export function addBotImConnection(input: BotImConnectionAddInput): Promise<BotImConnectionAddResult> {
  const api = botImConnectionApi();
  if (!api) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.add(input);
}

export function botImPluginBindingSupported(api: BotImConnectionApi | null): boolean {
  return typeof api?.bindPlugin === 'function';
}

export function bindBotImPluginConnection(
  api: BotImConnectionApi | null,
  input: Omit<BotImPluginBindInput, 'channel'>,
): Promise<BotImConnectionListPayload> {
  if (!api?.bindPlugin) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.bindPlugin({ channel: 'plugin', ...input });
}

export function removeBotImConnection(id: string): Promise<BotImConnectionRemoveResult> {
  const api = botImConnectionApi();
  if (!api) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.remove({ id });
}

/** 旧 preload 没有群聊接口时整个「群聊」小节不显示。 */
export function botImConnectionGroupsSupported(): boolean {
  const api = botImConnectionApi();
  return !!api && typeof api.listGroups === 'function' && typeof api.setGroupActivation === 'function';
}

export function listBotImConnectionGroups(id: string): Promise<BotImConnectionGroupsPayload> {
  const api = botImConnectionApi();
  if (!api?.listGroups) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.listGroups({ id });
}

export function setBotImConnectionGroupActivation(
  id: string,
  chatId: string,
  mode: BotImGroupActivationMode,
): Promise<BotImConnectionGroupsPayload> {
  const api = botImConnectionApi();
  if (!api?.setGroupActivation) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.setGroupActivation({ id, chatId, mode });
}

// 移植自 makecindy/cindy v0.1.206，Copyright 2026 XD Inc.，Apache-2.0。
export function botImConnectionDiscordChannelsSupported(api: BotImConnectionApi | null = botImConnectionApi()): boolean {
  return !!api && typeof api.listDiscordChannels === 'function' && typeof api.setDiscordChannelAccess === 'function';
}

export function discordChannelAccessSourceFor(api: BotImConnectionApi, id: string): DiscordChannelAccessSource {
  const checked = (payload: BotImDiscordChannelsPayload) => {
    if (payload.connectionId !== id || payload.accessVersion !== BOT_IM_DISCORD_ACCESS_VERSION) {
      throw new DiscordChannelAccessUnsupportedError();
    }
    return payload;
  };
  return {
    async load() {
      const payload = checked(await api.listDiscordChannels!({ id }));
      return { guilds: payload.guilds, access: payload.access, online: payload.online };
    },
    async save(access) {
      return checked(await api.setDiscordChannelAccess!({ id, access })).access;
    },
  };
}

/** 旧 preload 没有隐藏任务接口时整个小节不显示。 */
export function botImConnectionLanesSupported(): boolean {
  const api = botImConnectionApi();
  return !!api && typeof api.listLanes === 'function' && typeof api.resetLane === 'function';
}

export function listBotImConnectionLanes(id: string): Promise<BotImConnectionLanesPayload> {
  const api = botImConnectionApi();
  if (!api?.listLanes) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.listLanes({ id });
}

/** 让一条隐藏任务重新开始(下一条消息从干净的上下文开始, 记录保留)。 */
export function resetBotImConnectionLane(id: string, sessionId: string): Promise<BotImConnectionLanesPayload> {
  const api = botImConnectionApi();
  if (!api?.resetLane) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.resetLane({ id, sessionId });
}

/** 设置 → IM 机器人 里可以移给伙伴的个人 bot; 旧 preload 没有这个接口时当作没有。 */
export function listAdoptablePersonalBots(): Promise<BotImAdoptablePersonalBotsPayload> {
  const api = botImConnectionApi();
  if (!api?.listAdoptable) return Promise.resolve({ bots: [] });
  return api.listAdoptable();
}

/** 把个人 bot 移给伙伴(个人 bot 随之清空)。 */
export function adoptPersonalBot(input: BotImAdoptPersonalBotInput): Promise<BotImConnectionAddResult> {
  const api = botImConnectionApi();
  if (!api?.adopt) return Promise.reject(new Error('botImConnection IPC unavailable'));
  return api.adopt(input);
}

/** 飞书 app id 打码(头 4 尾 4), 列表里不展示完整身份。 */
export function maskBotImContextId(value: string): string {
  if (value.length <= 10) return value;
  return `${value.slice(0, 8)}••••${value.slice(-4)}`;
}
