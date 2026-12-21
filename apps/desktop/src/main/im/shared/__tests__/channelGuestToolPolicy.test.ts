import type { TurnPermissionPolicy } from '@cindy/maker-core';
import { describe, expect, it } from 'vitest';
import {
  channelForceConfirmMutatingToolCall, channelForceConfirmToolCall,
  channelGuestForceConfirmMutatingToolCall, channelGuestForceConfirmToolCall,
  isReadOnlyChannelToolName, isChannelMemoryToolCall, isGuestTurnAuthority, withGuestMemoryConfirmation,
} from '../channelToolPolicy.js';

describe('channel policy for OLUME memory in guest turns', () => {
  const memoryCalls: Array<[string, string, unknown]> = [
    ['legacy memory namespace', 'mcp__cindy_memory__call_tool', { name: 'memory_read' }],
    ['serialized dispatch', 'call_tool', JSON.stringify({ name: 'memory_write' })],
    ['Claude / Pi call_tool', 'mcp__olume_memory__call_tool', { name: 'memory_read', args: { filename: 'user_tone.md' } }],
    ['Codex elicitation', 'mcp:olume_memory', { toolParams: { name: 'call_tool', args: { name: 'memory_search', args: { query: 'x' } } } }],
    ['Codex elicitation without tool params', 'mcp:olume_memory', {}],
    ['bare inner action', 'memory_list', {}],
    ['nested dispatcher', 'mcp__other__call_tool', { name: 'memory_write', args: {} }],
    ['session search on the memory server', 'mcp__olume_memory__call_tool', { name: 'session_search', args: { query: 'x' } }],
    ['ACP colon wire format', 'mcp:olume_memory:call_tool', { name: 'session_search', args: { query: 'x' } }],
    ['ACP triple-underscore wire format', 'olume_memory___call_tool', { name: 'session_search', args: { query: 'x' } }],
    ['ACP single-underscore wire format without input', 'mcp_olume_memory_call_tool', undefined],
  ];

  it.each(memoryCalls)('treats %s as a memory call', (_label, toolName, input) => {
    expect(isChannelMemoryToolCall(toolName, input)).toBe(true);
    expect(channelGuestForceConfirmToolCall(toolName, input)).toBe(true);
    expect(channelGuestForceConfirmMutatingToolCall(toolName, input)).toBe(true);
  });

  it('leaves owner turns as they were: reading and writing memory is not force-confirmed', () => {
    expect(channelForceConfirmToolCall('mcp__olume_memory__call_tool', { name: 'memory_read', args: {} })).toBe(false);
    expect(channelForceConfirmToolCall('mcp:olume_memory', {
      toolParams: { name: 'call_tool', args: { name: 'memory_write', args: {} } },
    })).toBe(false);
  });

  it('keeps tool discovery and unrelated tools outside the memory rule', () => {
    expect(isChannelMemoryToolCall('mcp__olume_memory__list_tools', {})).toBe(false);
    expect(isChannelMemoryToolCall('mcp:olume_memory', { toolParams: { name: 'list_tools', args: {} } })).toBe(false);
    expect(isChannelMemoryToolCall('mcp:olume_memory:list_tools', {})).toBe(false);
    expect(isChannelMemoryToolCall('olume_memory___list_tools', {})).toBe(false);
    expect(isChannelMemoryToolCall('mcp_olume_memory_list_tools', {})).toBe(false);
    expect(isChannelMemoryToolCall('mcp__cindy_scheduler__call_tool', { name: 'schedule_list', args: {} })).toBe(false);
    expect(isChannelMemoryToolCall('Read', { file_path: 'memory_notes.md' })).toBe(false);
    expect(channelGuestForceConfirmToolCall('Read', { file_path: 'notes.md' })).toBe(false);
  });

  it('counts a guest, and an unidentified speaker in a group, as not the owner', () => {
    expect(isGuestTurnAuthority({ requesterAuthority: 'guest', source: 'group' })).toBe(true);
    expect(isGuestTurnAuthority({ requesterAuthority: 'guest', source: 'direct' })).toBe(true);
    expect(isGuestTurnAuthority({ requesterAuthority: 'unknown', source: 'group' })).toBe(true);
    expect(isGuestTurnAuthority({ requesterAuthority: 'unknown', source: 'direct' })).toBe(false);
    expect(isGuestTurnAuthority({ requesterAuthority: 'owner', source: 'group' })).toBe(false);
    expect(isGuestTurnAuthority(undefined)).toBe(false);
  });

  const policy = (
    authority: 'owner' | 'guest' | 'unknown',
    force: TurnPermissionPolicy['forceConfirmToolCall'],
    source: 'group' | 'direct' = 'group',
  ): TurnPermissionPolicy => ({
    origin: { kind: 'im', channel: 'telegram', taskId: 't' },
    autoReviewContext: { requesterAuthority: authority, source },
    confirmationSurface: 'channel',
    forceConfirmToolCall: force,
  });
  const read = ['mcp__olume_memory__call_tool', { name: 'memory_read', args: {} }] as const;

  it('adds the memory rule to a guest turn and keeps the function identities the wire encodes', () => {
    const guest = withGuestMemoryConfirmation(policy('guest', channelForceConfirmToolCall));
    expect(guest.forceConfirmToolCall).toBe(channelGuestForceConfirmToolCall);
    expect(guest.forceConfirmToolCall(...read)).toBe(true);
    expect(withGuestMemoryConfirmation(policy('unknown', channelForceConfirmMutatingToolCall)).forceConfirmToolCall)
      .toBe(channelGuestForceConfirmMutatingToolCall);
    expect(withGuestMemoryConfirmation(guest)).toBe(guest);
  });

  it('returns owner turns and private chats with an unverified sender unchanged', () => {
    const owner = policy('owner', channelForceConfirmToolCall);
    expect(withGuestMemoryConfirmation(owner)).toBe(owner);
    const wechat = policy('unknown', channelForceConfirmToolCall, 'direct');
    expect(withGuestMemoryConfirmation(wechat)).toBe(wechat);
  });

  it('wraps a custom policy instead of dropping its own rule', () => {
    const custom = withGuestMemoryConfirmation(policy('guest', (toolName) => toolName === 'Bash'));
    expect(custom.forceConfirmToolCall('Bash', {})).toBe(true);
    expect(custom.forceConfirmToolCall(...read)).toBe(true);
    expect(custom.forceConfirmToolCall('Read', {})).toBe(false);
  });
});

describe('isReadOnlyChannelToolName', () => {
  it('matches namespaced readonly tool leaves without catastrophic backtracking', () => {
    expect(isReadOnlyChannelToolName('mcp__olume_helper__list_tools')).toBe(true);
    expect(isReadOnlyChannelToolName('plugin::fs::Read')).toBe(true);
    expect(isReadOnlyChannelToolName('mcp__olume_helper__run_tool')).toBe(false);
    expect(isReadOnlyChannelToolName(`a${'-__'.repeat(50)}!`)).toBe(false);
  });
});
