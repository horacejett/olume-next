import { describe, expect, it } from 'vitest';
import {
  adaptImBotToExecutionSubject,
  adaptSharedTaskToExecutionSubject,
  resolveHostExecutionSubject,
} from '@cindy/maker-shared/execution-policy';

import {
  channelForceConfirmMutatingToolCall,
  channelForceConfirmToolCall,
  channelGuestForceConfirmMutatingToolCall,
  channelGuestForceConfirmToolCall,
  sharedTaskGuestForceConfirmToolCall,
} from '../../im/shared/channelToolPolicy.js';
import { decodeSendOptions, encodeSendOptions } from '../../remote-agent/wire.js';
import {
  materializeTurnPermissionPolicy,
  resolveCanonicalForceConfirmToolCall,
  resolveImBotTurnPermissionPolicy,
  resolvePeerInboxTurnPermissionPolicy,
  resolveSharedTaskGuestTurnPermissionPolicy,
  shouldHardDenyChannelDestructive,
} from '../executionPolicyBridgeCore.js';

describe('executionPolicyBridgeCore compatibility with existing remote agents', () => {
  it('resolves exact canonical forceConfirmToolCall function references required by remote-agent/wire.ts', () => {
    expect(resolveCanonicalForceConfirmToolCall('none')).toBeUndefined();
    expect(resolveCanonicalForceConfirmToolCall('destructive')).toBe(channelForceConfirmToolCall);
    expect(resolveCanonicalForceConfirmToolCall('mutating')).toBe(channelForceConfirmMutatingToolCall);
    expect(resolveCanonicalForceConfirmToolCall('guest-destructive')).toBe(channelGuestForceConfirmToolCall);
    expect(resolveCanonicalForceConfirmToolCall('guest-mutating')).toBe(channelGuestForceConfirmMutatingToolCall);
    expect(resolveCanonicalForceConfirmToolCall('guest-memory-only')).toBe(sharedTaskGuestForceConfirmToolCall);
  });

  it('never materializes a TurnPermissionPolicy for Self Zone subjects so bypassPermissions stays valid on ACP and Pi', () => {
    const ownerIm = adaptImBotToExecutionSubject({
      channel: 'feishu',
      isOwner: true,
      chatKind: 'group',
      companion: false,
    });
    expect(
      materializeTurnPermissionPolicy(ownerIm, {
        origin: { kind: 'im', channel: 'feishu', taskId: 'msg-1' },
        taskPermissionMode: 'bypassPermissions',
      }),
    ).toBeUndefined();
    expect(shouldHardDenyChannelDestructive(ownerIm)).toBe(false);

    const companion = resolveHostExecutionSubject({
      accountScopeActive: true,
      outlet: 'companion',
    });
    expect(
      materializeTurnPermissionPolicy(companion, {
        origin: { kind: 'desktop' },
        taskPermissionMode: 'auto',
      }),
    ).toBeUndefined();
    expect(shouldHardDenyChannelDestructive(companion)).toBe(false);
  });

  it('keeps stronger confirmation when the peer cannot represent guest memory policies', async () => {
    const feishuGuest = resolveImBotTurnPermissionPolicy({
      channel: 'feishu',
      isOwner: false,
      chatKind: 'group',
      companion: false,
      origin: { kind: 'im', channel: 'feishu', taskId: 'guest-feishu' },
    })!;
    const telegramGuest = resolveImBotTurnPermissionPolicy({
      channel: 'telegram',
      isOwner: false,
      chatKind: 'group',
      companion: false,
      origin: { kind: 'im', channel: 'telegram', taskId: 'guest-tg' },
    })!;
    const sharedGuest = resolveSharedTaskGuestTurnPermissionPolicy();
    const peerInboxGuest = resolvePeerInboxTurnPermissionPolicy('peer-msg-1');

    expect(feishuGuest.forceConfirmToolCall).toBe(channelGuestForceConfirmMutatingToolCall);
    expect(telegramGuest.forceConfirmToolCall).toBe(channelGuestForceConfirmToolCall);
    expect(sharedGuest.forceConfirmToolCall).toBe(sharedTaskGuestForceConfirmToolCall);
    expect(peerInboxGuest.forceConfirmToolCall).toBe(channelGuestForceConfirmToolCall);

    const callbacks = {
      onTranscriptUserEntry: async () => {},
      onInteractionStateChange: () => {},
      writeAttachment: async () => '/tmp/a',
    };

    // This desktop still uses the prior wire. Never degrade a guest callback
    // into an owner-only destructive check when the peer lacks guestMemory.
    for (const policy of [feishuGuest, telegramGuest, sharedGuest]) {
      const encoded = await encodeSendOptions({ turnPermissionPolicy: policy }, async () => Buffer.alloc(0));
      expect(encoded.wire.turnPolicy?.forceConfirm).toBe('all');
      const decoded = await decodeSendOptions(encoded.wire, callbacks);
      expect(decoded.turnPermissionPolicy?.forceConfirmToolCall(
        'mcp__olume_memory__call_tool', { name: 'memory_read', args: {} },
      )).toBe(true);
    }

    const sharedGuestSubject = adaptSharedTaskToExecutionSubject({ isSharedGuestTurn: true });
    expect(shouldHardDenyChannelDestructive(sharedGuestSubject)).toBe(false);
  });

  it('keeps supported guest origins and approvals through wire encoding and JSON serialization', async () => {
    const cases = [
      resolveImBotTurnPermissionPolicy({
        channel: 'feishu',
        isOwner: false,
        chatKind: 'group',
        companion: false,
        origin: { kind: 'im', channel: 'feishu', taskId: 'feishu-g' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'feishu',
        isOwner: false,
        chatKind: 'group',
        companion: true,
        scope: 'destructive',
        origin: { kind: 'im', channel: 'feishu', taskId: 'feishu-c' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'telegram',
        isOwner: false,
        chatKind: 'group',
        companion: false,
        origin: { kind: 'im', channel: 'telegram', taskId: 'tg-g' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'discord',
        isOwner: false,
        chatKind: 'group',
        companion: false,
        origin: { kind: 'im', channel: 'discord', taskId: 'dc-g' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'dingtalk',
        isOwner: false,
        chatKind: 'group',
        companion: false,
        origin: { kind: 'im', channel: 'dingtalk', taskId: 'dt-g' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'wecom',
        isOwner: false,
        chatKind: 'group',
        companion: false,
        origin: { kind: 'im', channel: 'wecom', taskId: 'wc-g' },
      })!,
      resolveImBotTurnPermissionPolicy({
        channel: 'wechat',
        isOwner: false,
        chatKind: 'direct',
        companion: false,
        origin: { kind: 'im', channel: 'wechat', taskId: 'wx-u' },
      })!,
      resolveSharedTaskGuestTurnPermissionPolicy(),
    ];

    const peerInboxPolicy = resolvePeerInboxTurnPermissionPolicy('peer-msg-wire');
    expect(peerInboxPolicy.origin).toEqual({ kind: 'im', channel: 'olume', taskId: 'peer-msg-wire' });
    expect(peerInboxPolicy.forceConfirmToolCall).toBe(channelGuestForceConfirmToolCall);
    expect(peerInboxPolicy.confirmationSurface).toBe('desktop');

    const stateChanges: string[] = [];
    const callbacks = {
      onTranscriptUserEntry: async () => {},
      onInteractionStateChange: (state: 'waiting' | 'resolved' | 'cancelled') => {
        stateChanges.push(state);
      },
      writeAttachment: async () => '/tmp/a',
    };

    for (const policy of cases) {
      const encoded = await encodeSendOptions({ turnPermissionPolicy: policy }, async () => Buffer.alloc(0));
      const wireClone = JSON.parse(JSON.stringify(encoded.wire));
      const decoded = await decodeSendOptions(wireClone, callbacks);
      expect(decoded.turnPermissionPolicy?.forceConfirmToolCall(
        'mcp__olume_memory__call_tool', { name: 'memory_read', args: {} },
      )).toBe(true);
      expect(decoded.turnPermissionPolicy?.origin).toEqual(policy.origin);
      expect(decoded.turnPermissionPolicy?.autoReviewContext).toEqual(policy.autoReviewContext);
      expect(decoded.turnPermissionPolicy?.confirmationSurface).toBe(policy.confirmationSurface);
      expect(decoded.turnPermissionPolicy?.confirmationTimeoutMs).toBe(policy.confirmationTimeoutMs);
    }

    const withCallback = resolveImBotTurnPermissionPolicy({
      channel: 'wechat',
      isOwner: false,
      chatKind: 'direct',
      companion: false,
      origin: { kind: 'im', channel: 'wechat', taskId: 'wx-cb' },
      onInteractionStateChange: () => {},
    })!;
    const encodedCb = await encodeSendOptions({ turnPermissionPolicy: withCallback }, async () => Buffer.alloc(0));
    const decodedCb = await decodeSendOptions(JSON.parse(JSON.stringify(encodedCb.wire)), callbacks);
    decodedCb.turnPermissionPolicy?.onInteractionStateChange?.('waiting');
    expect(stateChanges).toEqual(['waiting']);
  });
});
