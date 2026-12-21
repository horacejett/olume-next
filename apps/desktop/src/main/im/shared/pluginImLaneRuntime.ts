import { and, eq, inArray } from 'drizzle-orm';
import { PLUGIN_IM_BINDINGS_CHANGED } from '@cindy/plugin-protocol';

import {
  isPluginImExternalId,
  isPluginImSenderId,
  normalizePluginImPairingCandidates,
  type BotImPluginBindInput,
  type BotImPluginConnectionView,
} from '../../../shared/botImConnection.js';
import type {
  PluginImBindingView, PluginImLaneRequestOf,
} from '../../../shared/pluginTasks.js';
import { getDbClient } from '../../localDb/client/current.js';
import { botProfiles } from '../../localDb/schema.js';
import { requireObject, throwIpcError } from '../../utils/ipcValidate.js';
import {
  connectPluginImBinding, disconnectPluginImBindings, listPluginImBindings, pluginImOwnerGuard, readPluginImBindings,
  updatePluginImBinding, type PluginImBinding,
} from './pluginImConnectionStoreCore.js';
import { clearPluginImPairingCandidates, pluginImCandidateViews, replacePluginImCandidates } from './pluginImPairingCandidates.js';

export type { PluginImBinding } from './pluginImConnectionStoreCore.js';
interface PluginDescriptor {
  name: string;
  enabled: boolean;
  approval: string;
}

interface PluginImPorts {
  readPlugin(pluginId: string): PluginDescriptor | undefined;
  changed(): void;
  send(pluginId: string, message: { type: typeof PLUGIN_IM_BINDINGS_CHANGED }): void;
}

let ports: PluginImPorts | undefined;

export function configurePluginImLanes(next: PluginImPorts | undefined): void {
  ports = next;
  clearPluginImPairingCandidates();
}

export async function listActivePluginImBindings(pluginId: string): Promise<PluginImBindingView[]> {
  const assertOwner = pluginImOwnerGuard();
  const bindings = () => {
    assertOwner();
    if (!ports?.readPlugin(pluginId)?.enabled) throwIpcError('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
    return readPluginImBindings().filter(entry => entry.active && entry.pluginId === pluginId);
  };
  const ids = bindings().map(entry => entry.botId);
  if (!ids.length) return [];
  const profiles = await getDbClient().drizzle.select({ id: botProfiles.id, name: botProfiles.displayName })
    .from(botProfiles).where(and(inArray(botProfiles.id, ids), eq(botProfiles.status, 'active')));
  const names = new Map(profiles.map(profile => [profile.id, profile.name]));
  return bindings().flatMap(entry => {
    const botName = names.get(entry.botId);
    return botName === undefined ? [] : [{ id: entry.id, botId: entry.botId, botName,
      ownerPaired: Boolean(entry.ownerSenderId && entry.ownerRouteKey), allowGroupPluginTools: entry.allowGroupPluginTools === true }];
  });
}

export function setPluginImPairingCandidates(pluginId: string, value: unknown): { reported: true } {
  const assertOwner = pluginImOwnerGuard();
  assertOwner();
  if (!ports?.readPlugin(pluginId)?.enabled) throwIpcError('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
  const candidates = normalizePluginImPairingCandidates(value);
  if (!candidates) throwIpcError('INVALID_PARAMS', 'INVALID_IM_PAIRING_CANDIDATES');
  replacePluginImCandidates(pluginId, candidates);
  ports.changed();
  return { reported: true };
}

export function pluginImPairingCandidateViews() {
  return pluginImCandidateViews(id => ports?.readPlugin(id)?.enabled === true);
}

export function pluginImConnectionViews(botId?: string): BotImPluginConnectionView[] {
  if (!ports) return [];
  return listPluginImBindings().flatMap((binding) => {
    if (!binding.active || (botId !== undefined && botId !== binding.botId)) return [];
    const plugin = ports?.readPlugin(binding.pluginId);
    return [{
      id: binding.id,
      botId: binding.botId,
      pluginId: binding.pluginId,
      name: plugin?.name ?? binding.name,
      availability: plugin?.enabled ? 'enabled' : plugin ? 'disabled' : 'uninstalled',
      status: plugin?.enabled ? binding.status : { kind: 'offline' },
      ownerSenderId: binding.ownerSenderId,
      ownerRouteKey: binding.ownerRouteKey,
      allowGroupPluginTools: binding.allowGroupPluginTools === true,
    }];
  });
}

export function isActivePluginImConnection(id: string): boolean {
  return !!ports && listPluginImBindings().some((entry) => entry.id === id && entry.active);
}

async function requireActiveBot(botId: string): Promise<void> {
  const [bot] = await getDbClient().drizzle.select({ status: botProfiles.status })
    .from(botProfiles).where(eq(botProfiles.id, botId)).limit(1);
  if (bot?.status !== 'active') throwIpcError('NOT_FOUND', 'BOT_UNAVAILABLE');
}

export async function bindPluginImConnection(payload: unknown): Promise<void> {
  const value = requireObject(payload);
  const { botId, pluginId, connectionId, ownerSenderId, ownerRouteKey, allowGroupPluginTools } = value;
  if (Object.keys(value).some((key) => !['channel', 'botId', 'pluginId', 'connectionId', 'ownerSenderId', 'ownerRouteKey', 'allowGroupPluginTools'].includes(key))
    || (allowGroupPluginTools !== undefined && typeof allowGroupPluginTools !== 'boolean')
    || !isPluginImExternalId(botId) || !isPluginImExternalId(pluginId)
    || (connectionId !== undefined && (typeof connectionId !== 'string' || !/^[a-f0-9]{12}$/.test(connectionId)))
    || ((ownerSenderId !== undefined || ownerRouteKey !== undefined)
      && (!isPluginImSenderId(ownerSenderId) || !isPluginImExternalId(ownerRouteKey)))) {
    throwIpcError('INVALID_PARAMS', 'INVALID_IM_BINDING');
  }
  const assertOwner = pluginImOwnerGuard();
  const plugin = ports?.readPlugin(pluginId);
  if (!plugin?.enabled) throwIpcError('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
  const assertCurrent = () => {
    assertOwner();
    const current = ports?.readPlugin(pluginId);
    if (!current?.enabled || current.approval !== plugin.approval) {
      throwIpcError('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
    }
  };
  assertCurrent();
  await requireActiveBot(botId);
  const input: BotImPluginBindInput = {
    channel: 'plugin', botId, pluginId, connectionId, allowGroupPluginTools,
    ...(isPluginImExternalId(ownerSenderId) && isPluginImExternalId(ownerRouteKey) ? { ownerSenderId, ownerRouteKey } : {}),
  };
  await connectPluginImBinding(input, plugin.name, assertCurrent);
  assertCurrent();
  ports?.send(pluginId, { type: PLUGIN_IM_BINDINGS_CHANGED });
  ports?.changed();
}

export async function unbindPluginImConnection(id: string): Promise<void> {
  await disconnectBindings(entry => entry.id === id);
}

export async function unbindPluginImConnectionsForBot(botId: string): Promise<void> {
  if (!ports || !listPluginImBindings().some((entry) => entry.botId === botId && entry.active)) return;
  await disconnectBindings(entry => entry.botId === botId);
}

async function disconnectBindings(matches: (entry: PluginImBinding) => boolean): Promise<void> {
  const assertOwner = pluginImOwnerGuard();
  const affected = await disconnectPluginImBindings(matches);
  assertOwner();
  for (const pluginId of affected) ports?.send(pluginId, { type: PLUGIN_IM_BINDINGS_CHANGED });
  ports?.changed();
}

export function assertPluginImBinding(pluginId: string, botId: string, expectedGeneration?: string): PluginImBinding {
  if (!ports?.readPlugin(pluginId)?.enabled) throwIpcError('PERMISSION_DENIED', 'IM_PLUGIN_UNAVAILABLE');
  const binding = readPluginImBindings().find((entry) => entry.active && entry.pluginId === pluginId && entry.botId === botId);
  if (!binding || (expectedGeneration !== undefined && binding.generation !== expectedGeneration)) {
    throwIpcError('PERMISSION_DENIED', 'IM_BINDING_REQUIRED');
  }
  return binding;
}

function bindingGuard(binding: PluginImBinding): () => void {
  const assertOwner = pluginImOwnerGuard();
  return () => {
    assertOwner();
    assertPluginImBinding(binding.pluginId, binding.botId, binding.generation);
  };
}

export async function reportPluginImStatus(pluginId: string, request: PluginImLaneRequestOf<'reportStatus'>): Promise<{ reported: true }> {
  const binding = assertPluginImBinding(pluginId, request.botId);
  const assertCurrent = bindingGuard(binding);
  await requireActiveBot(request.botId);
  await updatePluginImBinding(binding, (current) => {
    current.status = { kind: request.status, ...(request.detail !== undefined ? { detail: request.detail } : {}) };
  }, assertCurrent);
  ports?.changed();
  return { reported: true };
}
