import { useEffect, useState, useSyncExternalStore } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { isScopedPeer } from '@cindy/device-link';

import type { ChatMessage } from '@/hooks/useCCAgentChat';
import { useOptionalAuthDeviceId } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useRemoteDevices } from '@/features/device-link/remoteProjectsStore';
import { getStickySessionDeviceId } from '@/features/device-link/stickySessionOrigin';
import { Button } from '@/components/ui/button';
import { toast } from '@/lib/toast';
import type { RenderItem } from './messageWorkGroups';

function isSendToSession(message: ChatMessage): boolean {
  // Claude 使用双下划线，Pi 和 Codex 经 parseMessageToolUse 后使用冒号。
  // 只认内置助手，第三方工具的同名后缀不能生成远控设置按钮。
  const name = (message.toolName ?? '').replace(/^mcp__/, 'mcp:').replace(/__/g, ':');
  if (/^(?:mcp:(?:cindy|olume)_helper:)?send_to_session$/.test(name)) return true;
  if (!/^(?:mcp:(?:cindy|olume)_helper:)?call_tool$/.test(name)) return false;
  let input = message.toolInput as { name?: unknown } | string | null | undefined;
  if (typeof input === 'string') {
    try { input = JSON.parse(input) as { name?: unknown }; }
    catch { return false; }
  }
  return typeof input === 'object' && input?.name === 'send_to_session';
}

function readToolResult(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try { return readToolResult(JSON.parse(value)); } catch { return null; }
  }
  if (Array.isArray(value)) {
    for (const part of value) {
      const found = readToolResult((part as { text?: unknown } | null)?.text ?? part);
      if (found) return found;
    }
    return null;
  }
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

export interface ReplyAccessPrompt {
  block: 'remote-control' | 'controller-revoked';
  deviceId: string | null;
  delivered: boolean;
}

function replyAccessPromptOf(content: unknown): ReplyAccessPrompt | null {
  const result = readToolResult(content);
  if (!result || (result.ok !== true && result.ok !== false)) return null;
  const delivered = result.ok === true;
  const fields = delivered ? result : result.data;
  if (!fields || typeof fields !== 'object') return null;
  const { reply_access: access, reply_access_prompt: prompt, target_device_id: deviceId } = fields as Record<string, unknown>;
  if (prompt !== true) return null;
  const block = access === 'remote_control_off' ? 'remote-control' : access === 'controller_revoked' ? 'controller-revoked' : null;
  const device = typeof deviceId === 'string' && deviceId ? deviceId : null;
  if (device && (device === 'local' || isScopedPeer(device))) return null;
  if (!block || (block === 'controller-revoked' && !device)) return null;
  return { block, deviceId: device, delivered };
}

export function collectReplyAccessPrompts(turn: readonly ChatMessage[]): ReplyAccessPrompt[] {
  let sends: Set<string> | undefined;
  for (const message of turn) {
    if (message.role !== 'tool_use' || !message.toolUseId || !isSendToSession(message)) continue;
    (sends ??= new Set()).add(message.toolUseId);
  }
  if (!sends) return [];
  const found = new Map<string | null, ReplyAccessPrompt>();
  for (const message of turn) {
    if (message.role !== 'tool_result' || !message.toolUseId || !sends.has(message.toolUseId)) continue;
    const prompt = replyAccessPromptOf(message.content);
    if (prompt && (found.get(prompt.deviceId)?.delivered !== false)) found.set(prompt.deviceId, prompt);
  }
  return [...found.values()];
}

interface InboundAccess {
  enabled: boolean;
  revoked: readonly string[];
  owner: ReturnType<typeof getDataOwnerGeneration>;
}

function useInboundAccess(active: boolean): InboundAccess | null {
  const [access, setAccess] = useState<InboundAccess | null>(null);
  // 旧提示不能在新账号重新读取设置或发起授权。
  const [owner] = useState(getDataOwnerGeneration);
  const currentOwner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  useEffect(() => {
    const api = window.electronAPI?.deviceLink;
    if (!active || !api?.getState || owner !== currentOwner) return;
    let disposed = false;
    let hasSnapshot = false;
    let enabledFromEvent: boolean | undefined;
    const off = api.onControlEnabledChanged?.(({ remoteControlEnabled, revokedControllers }) => {
      if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
      enabledFromEvent = remoteControlEnabled;
      if (revokedControllers) {
        hasSnapshot = true;
        setAccess({ owner, enabled: remoteControlEnabled, revoked: revokedControllers });
      } else {
        setAccess(previous => previous ? { ...previous, enabled: remoteControlEnabled } : previous);
      }
    });
    void api.getState().then(state => {
      if (!disposed && !hasSnapshot && isDataOwnerGenerationCurrent(owner)) {
        setAccess({ owner, enabled: enabledFromEvent ?? state.remoteControlEnabled, revoked: state.revokedControllers });
      }
    }).catch(() => undefined);
    return () => { disposed = true; off?.(); };
  }, [active, owner, currentOwner]);
  return access?.owner === currentOwner ? access : null;
}

const REPLY_ACCESS_MESSAGE = {
  'remote-control': { sent: 'chat.botStartedTasks.replyAccess.offSent', notSent: 'chat.botStartedTasks.replyAccess.offNotSent' },
  'controller-revoked': { sent: 'chat.botStartedTasks.replyAccess.revokedSent', notSent: 'chat.botStartedTasks.replyAccess.revokedNotSent' },
} as const;

function ReplyAccessNotice({ prompt, access, deviceName }: { prompt: ReplyAccessPrompt; access: InboundAccess; deviceName?: string }) {
  const { t } = useTranslation();
  const [granted, setGranted] = useState(false);
  const [pending, setPending] = useState(false);
  const block = !access.enabled ? 'remote-control'
    : prompt.deviceId && access.revoked.includes(prompt.deviceId) ? 'controller-revoked' : null;
  if (!block && !granted) return null;
  const grant = async () => {
    if (pending || !isDataOwnerGenerationCurrent(access.owner)) return;
    const api = window.electronAPI.deviceLink;
    setPending(true);
    try {
      if (block === 'remote-control') await api.setEnabled(true);
      else if (prompt.deviceId) await api.restore(prompt.deviceId);
      if (isDataOwnerGenerationCurrent(access.owner)) setGranted(true);
    } catch {
      if (isDataOwnerGenerationCurrent(access.owner)) toast.error(t('chat.botStartedTasks.replyAccess.failed'));
    } finally {
      setPending(false);
    }
  };
  const message = block
    ? t(REPLY_ACCESS_MESSAGE[block][prompt.delivered ? 'sent' : 'notSent'])
    : t(prompt.delivered ? 'chat.botStartedTasks.replyAccess.grantedSent' : 'chat.botStartedTasks.replyAccess.grantedNotSent');
  return (
    <div className="mt-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-13 leading-[1.54] text-[var(--text-primary)]"
      data-testid="reply-access-notice" data-block={block ?? 'granted'}>
      <span className="flex min-w-0 items-start gap-1.5">
        <Info size={14} strokeWidth={1.75} aria-hidden className="relative top-[3px] shrink-0" />
        <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{deviceName ? <strong>{deviceName}: </strong> : null}{message}</span>
      </span>
      {block ? (
        <Button size="xs" variant="secondary" loading={pending} onClick={() => { void grant(); }}>
          {t(block === 'remote-control' ? 'chat.botStartedTasks.replyAccess.allow' : 'chat.botStartedTasks.replyAccess.restore')}
        </Button>
      ) : null}
    </div>
  );
}

function ReplyAccessNotices({ prompts, hostSessionId }: { prompts: readonly ReplyAccessPrompt[]; hostSessionId?: string }) {
  const selfDeviceId = useOptionalAuthDeviceId();
  const hostDeviceId = getStickySessionDeviceId(hostSessionId);
  const onThisComputer = !hostDeviceId || hostDeviceId === 'local' || hostDeviceId === selfDeviceId;
  const access = useInboundAccess(onThisComputer);
  const devices = useRemoteDevices();
  if (!onThisComputer || !access) return null;
  const visible = access.enabled ? prompts : [prompts.find(prompt => !prompt.delivered) ?? prompts[0]!];
  return visible.map(prompt => (
    <ReplyAccessNotice
      key={JSON.stringify([hostSessionId, prompt.deviceId])}
      prompt={prompt}
      access={access}
      deviceName={access.enabled && prompt.deviceId
        ? devices.find(device => device.deviceId === prompt.deviceId)?.deviceName ?? prompt.deviceId.slice(0, 8)
        : undefined}
    />
  ));
}

export function ReplyAccessFooter({ replyAccess, hostSessionId }: {
  replyAccess: readonly ReplyAccessPrompt[];
  hostSessionId?: string;
}) {
  if (!replyAccess.length || isScopedPeer(getStickySessionDeviceId(hostSessionId) ?? '')) return null;
  return <ReplyAccessNotices prompts={replyAccess} hostSessionId={hostSessionId} />;
}

/** 和上游一样，归入本轮最后一条可见回答。没有回答时保留独立提示。 */
export function attachReplyAccess(items: RenderItem[]): RenderItem[] {
  if (!items.some(item => item.type === 'reply_access')) return items;
  const result: RenderItem[] = [];
  for (const item of items) {
    if (item.type !== 'reply_access') { result.push(item); continue; }
    let reply = -1;
    for (let index = result.length - 1; index >= 0; index -= 1) {
      const candidate = result[index]!;
      if (candidate.type === 'message' && candidate.message.role === 'user') break;
      if (candidate.type === 'message' && candidate.message.role === 'assistant' && candidate.message.content.trim()) {
        reply = index;
        break;
      }
    }
    const target = result[reply];
    if (target?.type === 'message') {
      result[reply] = { ...target, message: { ...target.message, replyAccess: item.replyAccess } };
    } else {
      result.push(item);
    }
  }
  return result;
}
