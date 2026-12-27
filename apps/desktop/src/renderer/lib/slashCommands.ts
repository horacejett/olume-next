/**
 * Slash command palette helper —— ChatInput `/` 三源汇总 + dispatch。
 *
 * 三源 (palette refactor) :
 *   - desktop       : main 进程 DesktopCommandRegistry, 通过 IPC 拉取
 *   - agent-builtin : agent 子类硬编码白名单, 通过 IPC 拉取
 *   - agent-skill   : agent 用户/项目目录扫描, 通过 IPC 拉取
 *
 * 三者合并成 UnifiedCommand[] 给 SlashCommandPalette 渲染。
 * dispatch 时按 cmd.kind 分流:
 *   - 'desktop'        → executeDesktopCommand IPC (main 那边广播 DESKTOP_COMMAND_TRIGGERED)
 *   - 'agent-builtin'  → 当 prompt 前缀 send 给当前 session
 *   - 'agent-skill'    → 同 agent-builtin
 *
 * 模块本身 UI-agnostic, 不依赖 React; SlashCommandPalette / ChatInput / CCAgentSessionView
 * 各自消费这里的纯函数, 方便单测。
 */

import type { UnifiedCommand, AgentKind } from '@cindy/maker-core';
import { isSharedTaskPeer } from '@cindy/device-link';
import { leadingSlashInvocation } from '@cindy/maker-shared';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import type { PiPackageCommandRuntimeStatus } from '@/../shared/piPackages';
import { builtInSkillNameFromCommand, isCindyBuiltInSkillMetadata } from '@/../shared/cindyBuiltInSkills';
import type { BuiltInSkillDraftIntent } from './composerDraftStore';

export { leadingSlashInvocation };

import { createLogger } from '@/lib/logger';

const log = createLogger('SlashCommands');
const shadowedUnavailableSkillsByCommands = new WeakMap<UnifiedCommand[], Set<string>>();
const rostersWithUnreadSkills = new WeakSet<UnifiedCommand[]>();

export type { UnifiedCommand } from '@cindy/maker-core';

export interface HelpCardCommand {
  name: string;
  description?: string;
  source: string;
  builtIn?: boolean;
}

/** Preserve Main-attested built-in identity when commands enter a persisted help card. */
export function commandsForHelpCard(commands: readonly UnifiedCommand[]): HelpCardCommand[] {
  return commands.map((command) => ({
    name: command.name,
    description: 'description' in command ? command.description : undefined,
    source: command.kind === 'agent-skill' ? command.source : command.kind,
    ...(command.kind === 'agent-skill' && command.builtIn === true ? { builtIn: true } : {}),
  }));
}

export const PI_RUNTIME_SKILL_RETRY_DELAYS_MS = [100, 250, 500, 1_000, 2_000, 4_000] as const;

export function isSlashCommandUnavailable(command: UnifiedCommand): boolean {
  return command.kind === 'agent-skill'
    && (
      (command.scope === 'repo' && command.runtimeStatus === 'discovered')
      || command.runtimeStatus === 'unknown'
      || command.runtimeStatus === 'failed'
    );
}

export function isCindyOfficialSlashCommand(command: UnifiedCommand): boolean {
  return command.kind === 'agent-skill' && isCindyBuiltInSkillMetadata(command);
}

export function hasAvailableSlashCommand(commands: readonly UnifiedCommand[]): boolean {
  return commands.some((command) => !isSlashCommandUnavailable(command));
}

export function slashCommandInvocationName(command: UnifiedCommand): string {
  return command.kind === 'agent-skill' && command.runtimeCommandName
    ? command.runtimeCommandName
    : command.name;
}

/**
 * Palette / composer keep the human name (`/git`). Rewrite only at dispatch so
 * Pi receives the runtime alias (`/skill:git`) without leaking it into the UI.
 */
export function rewriteAgentSkillInvocationForDispatch(
  message: string,
  command: UnifiedCommand | undefined,
): string {
  if (
    !command ||
    command.kind !== 'agent-skill' ||
    !command.runtimeCommandName ||
    isSlashCommandUnavailable(command)
  ) {
    return message;
  }
  const leading = leadingSlashInvocation(message);
  if (!leading || leading.name.toLowerCase() !== command.name.toLowerCase()) return message;
  return `${message.slice(0, leading.start)}/${command.runtimeCommandName}${message.slice(leading.end)}`;
}

/** Rewrite `/git` → `/skill:git` even when the skill is still `discovered`. */
export function rewritePiSkillAliasFromCommand(
  message: string,
  command: UnifiedCommand | undefined,
): string {
  const leading = leadingSlashInvocation(message);
  if (
    !leading
    || command?.kind !== 'agent-skill'
    || !command.runtimeCommandName
    || leading.name.toLowerCase() !== command.name.toLowerCase()
  ) {
    return rewriteAgentSkillInvocationForDispatch(message, command);
  }
  return `${message.slice(0, leading.start)}/${command.runtimeCommandName}${message.slice(leading.end)}`;
}

/** First-message / worktree send paths that skip SessionView dispatch. */
export async function rewritePiSkillMessageForSend(params: {
  agentKind: AgentKind;
  message: string;
  workingDir?: string | null;
  sessionId?: string;
}): Promise<string> {
  if (params.agentKind !== 'pi' && params.agentKind !== 'claude-code') return params.message;
  const leading = leadingSlashInvocation(params.message);
  if (!leading) return params.message;
  const commands = await loadAllCommands(params.agentKind, params.workingDir, {
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
  });
  const hit = commands.find((command) => command.name.toLowerCase() === leading.name.toLowerCase());
  return params.agentKind === 'pi' ? rewritePiSkillAliasFromCommand(params.message, hit)
    : rewriteAgentSkillInvocationForDispatch(params.message, hit);
}

/** Preserve a routed built-in choice when the user changes the draft's engine or computer. */
export async function rewriteBuiltInSkillDraftForSend(params: {
  message: string;
  intent: BuiltInSkillDraftIntent;
  agentKind: AgentKind;
  workingDir?: string | null;
  deviceId?: string;
  remoteHostId?: string | null;
}): Promise<string | null> {
  const leading = leadingSlashInvocation(params.message);
  if (!leading || leading.name !== params.intent.commandName) return params.message;
  // SSH has no Cindy built-in catalog. Never resolve that task against local files.
  if (params.remoteHostId) return null;
  const intendedSkill = builtInSkillNameFromCommand(params.intent.name);
  if (!intendedSkill) return null;
  const commands = await loadAllCommands(params.agentKind, params.workingDir, {
    forceReload: true,
  }, params.deviceId);
  const skill = commands.find((command) => (
    command.kind === 'agent-skill'
    && command.builtIn === true
    && command.enabled !== false
    && !isSlashCommandUnavailable(command)
    && builtInSkillNameFromCommand(command.name) === intendedSkill
  ));
  if (!skill) return null;
  return `${params.message.slice(0, leading.start)}/${slashCommandInvocationName(skill)}${params.message.slice(leading.end)}`;
}

/**
 * Rebase persisted/render-only inline ranges after the leading slash-command
 * token grows or shrinks during runtime alias rewriting.
 */
export function rebaseInlineRangesAfterSlashCommandRewrite<T extends { start: number; end: number }>(
  ranges: readonly T[],
  originalMessage: string,
  rewrittenMessage: string,
): T[] {
  if (originalMessage === rewrittenMessage) return [...ranges];
  const originalCommand = leadingSlashInvocation(originalMessage);
  const rewrittenCommand = leadingSlashInvocation(rewrittenMessage);
  if (!originalCommand || !rewrittenCommand) return [...ranges];

  const boundary = originalCommand.end;
  const delta = (rewrittenCommand.end - rewrittenCommand.start)
    - (originalCommand.end - originalCommand.start);
  if (delta === 0) return [...ranges];
  return ranges.map((range) => ({
    ...range,
    start: range.start >= boundary ? range.start + delta : range.start,
    end: range.end >= boundary ? range.end + delta : range.end,
  }));
}

/** First available command index, or 0 when nothing is available/present. */
export function firstAvailableSlashCommandIndex(commands: readonly UnifiedCommand[]): number {
  const index = commands.findIndex((command) => !isSlashCommandUnavailable(command));
  return index >= 0 ? index : 0;
}

/** Move with wraparound while skipping unavailable discovered project skills. */
export function nextAvailableSlashCommandIndex(
  commands: readonly UnifiedCommand[],
  current: number,
  delta: 1 | -1,
): number {
  if (commands.length === 0) return current;
  let index = current;
  for (let step = 0; step < commands.length; step++) {
    index = (index + delta + commands.length) % commands.length;
    if (!isSlashCommandUnavailable(commands[index])) return index;
  }
  return current;
}

export type SlashCommandRosterStatus = 'loading' | 'refreshing' | 'ready' | 'error';

export interface SlashCommandRosterState {
  contextKey: string;
  reuseKey?: string;
  ownedContextKey?: string;
  status: SlashCommandRosterStatus;
  commands: UnifiedCommand[];
}

export const EMPTY_SLASH_COMMANDS: UnifiedCommand[] = [];

function sameCommandItem(a: UnifiedCommand, b: UnifiedCommand): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.name !== b.name) return false;
  if (('description' in a ? a.description : undefined) !== ('description' in b ? b.description : undefined)) return false;
  if (a.kind === 'desktop' && b.kind === 'desktop') {
    return a.label === b.label && a.meta === b.meta;
  }
  if (a.kind === 'agent-skill' && b.kind === 'agent-skill') {
    return a.source === b.source
      && a.scope === b.scope
      && a.enabled === b.enabled
      && a.runtimeStatus === b.runtimeStatus
      && a.runtimeCommandName === b.runtimeCommandName
      && a.builtIn === b.builtIn
      && a.path === b.path
      && a.origin === b.origin;
  }
  return true;
}

function sameCommandList(a: UnifiedCommand[], b: UnifiedCommand[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  if (hasUnavailableProjectSkillPreview(a) !== hasUnavailableProjectSkillPreview(b)) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameCommandItem(a[i]!, b[i]!)) return false;
  }
  return true;
}

export function canReuseSlashCommandRoster(
  state: SlashCommandRosterState,
  reuseKey?: string,
): boolean {
  return Boolean(
    reuseKey
    && state.reuseKey === reuseKey
    && (state.status === 'ready' || state.status === 'refreshing'),
  );
}

export function beginSlashCommandRosterLoad(
  current: SlashCommandRosterState,
  contextKey: string,
  reuseKey?: string,
): SlashCommandRosterState {
  if (
    current.contextKey === contextKey &&
    (current.status === 'ready' || current.status === 'refreshing')
  ) {
    return {
      ...current,
      ...(reuseKey !== undefined ? { reuseKey } : {}),
      status: 'refreshing',
    };
  }
  if (canReuseSlashCommandRoster(current, reuseKey)) {
    return {
      contextKey,
      reuseKey,
      ownedContextKey: current.ownedContextKey ?? current.contextKey,
      status: 'refreshing',
      commands: current.commands,
    };
  }
  return {
    contextKey,
    ...(reuseKey !== undefined ? { reuseKey } : {}),
    status: 'loading',
    commands: EMPTY_SLASH_COMMANDS,
  };
}

export function completeSlashCommandRosterLoad(
  current: SlashCommandRosterState,
  contextKey: string,
  commands: UnifiedCommand[],
  reuseKey?: string,
): SlashCommandRosterState {
  const sameCommands =
    (current.contextKey === contextKey || canReuseSlashCommandRoster(current, reuseKey))
    && sameCommandList(current.commands, commands);
  const unreadSkillsChanged =
    rostersWithUnreadSkills.has(current.commands) !== rostersWithUnreadSkills.has(commands);
  const nextCommands = sameCommands && !unreadSkillsChanged ? current.commands : commands;
  if (
    current.contextKey === contextKey
    && current.reuseKey === reuseKey
    && current.ownedContextKey === contextKey
    && current.status === 'ready'
    && current.commands === nextCommands
  ) {
    return current;
  }
  return {
    contextKey,
    ...(reuseKey !== undefined ? { reuseKey } : {}),
    ownedContextKey: contextKey,
    status: 'ready',
    commands: nextCommands,
  };
}

export function failSlashCommandRosterLoad(
  current: SlashCommandRosterState,
  contextKey: string,
): SlashCommandRosterState {
  if (
    current.contextKey === contextKey
    && current.status === 'refreshing'
    && (current.ownedContextKey === undefined || current.ownedContextKey === contextKey)
  ) {
    rostersWithUnreadSkills.add(current.commands);
    return { ...current, status: 'ready' };
  }
  return { contextKey, status: 'error', commands: EMPTY_SLASH_COMMANDS };
}

export function isSlashCommandRosterReady(
  state: SlashCommandRosterState,
  contextKey: string,
): boolean {
  return (
    state.contextKey === contextKey &&
    (state.status === 'ready' || state.status === 'refreshing')
  );
}

// device-link 远程会话下 desktop 命令**全量可用**:业务语义在「会话归属设备」的命令
// (/goal /learn /cmd)由控制端 main(commands/builtins.ts)按 ctx.deviceId 经隧道路由
// 到被控端对应 channel(maker:goal:* / learn:* / desktop-cmd:run,均在 REMOTE_INVOKE_ALLOWLIST);
// 纯控制端 UI 命令(/help /clear /workflows /jump-session /issue)本就与会话归属无关。
// 正常会话由 agent-skill /learn 覆盖兼容入口；SSH 无法扫描远端 Skill 时保留 Desktop 路由。
// 历史上这里有一张 DEVICE_LINK_UNAVAILABLE 黑名单(goal/learn,reviewer #354 / Codex #483
// 时代控制端还没有隧道路由)—— 隧道链路打通后已删除;被控端版本过旧不支持对应 channel 时,
// main 会广播 error: 'remote-unsupported',renderer toast 提示,不再静默剔除命令。

/**
 * 合并三源 → UnifiedCommand[]。
 * 优先级 (同名时谁覆盖谁) : agent-skill > desktop > agent-builtin。
 *   - agent-skill 排第一;同名时 Main 验证过的 Cindy 内置 Skill 优先。
 *   - desktop 第二: app 内置功能 (/help, /clear)
 *   - agent-builtin 兜底: agent 自带 (/compact)
 *
 * Skill 类目内 Cindy 内置项优先，其余按 name 字母序；不同类目按上述优先级排。
 */
export function mergeCommands(
  desktop: UnifiedCommand[],
  agentBuiltin: UnifiedCommand[],
  agentSkill: UnifiedCommand[],
): UnifiedCommand[] {
  const seen = new Set<string>();
  const result: UnifiedCommand[] = [];
  const shadowedUnavailableSkills = new Set<string>();
  const availableSkills = agentSkill.filter((command) => !isSlashCommandUnavailable(command));
  const unavailableSkills = agentSkill.filter(isSlashCommandUnavailable);
  const tiers: UnifiedCommand[][] = [
    availableSkills.sort((a, b) => (
      Number(isCindyOfficialSlashCommand(b)) - Number(isCindyOfficialSlashCommand(a))
      || a.name.localeCompare(b.name)
    )),
    [...desktop].sort((a, b) => a.name.localeCompare(b.name)),
    [...agentBuiltin].sort((a, b) => a.name.localeCompare(b.name)),
    unavailableSkills.sort((a, b) => a.name.localeCompare(b.name)),
  ];
  for (const tier of tiers) {
    for (const cmd of tier) {
      if (seen.has(cmd.name)) {
        if (isSlashCommandUnavailable(cmd)) {
          shadowedUnavailableSkills.add(cmd.name.toLowerCase());
        } else {
          log.warn(`Slash command "/${cmd.name}" already provided by higher-priority tier; skipping ${cmd.kind}.`);
        }
        continue;
      }
      seen.add(cmd.name);
      result.push(cmd);
    }
  }
  if (shadowedUnavailableSkills.size > 0) {
    shadowedUnavailableSkillsByCommands.set(result, shadowedUnavailableSkills);
  }
  return result;
}

function hasShadowedUnavailableSkill(
  commands: UnifiedCommand[],
  commandName: string,
): boolean {
  return shadowedUnavailableSkillsByCommands.get(commands)?.has(commandName.toLowerCase()) ?? false;
}

export function isDesktopCommandConfirmed(
  state: SlashCommandRosterState,
  contextKey: string,
  commandName: string,
): boolean {
  return state.contextKey === contextKey
    && state.status === 'ready'
    && !rostersWithUnreadSkills.has(state.commands)
    && !hasShadowedUnavailableSkill(state.commands, commandName)
    && state.commands.find((command) => command.name.toLowerCase() === commandName.toLowerCase())?.kind === 'desktop';
}

export function hasUnavailableProjectSkillPreview(commands: UnifiedCommand[]): boolean {
  return commands.some(isSlashCommandUnavailable)
    || (shadowedUnavailableSkillsByCommands.get(commands)?.size ?? 0) > 0;
}

/**
 * 包含过滤(case-insensitive); 精确匹配优先,其次是前缀匹配,最后是普通包含匹配。
 *
 * `/`、`$` 两类命令都复用这套筛选，输入命令中间的关键词也能命中，
 * 与 `@` 资源面板的搜索体验保持一致。
 */
export function filterSlashCommands(
  commands: UnifiedCommand[],
  query: string,
  limit = 25,
): UnifiedCommand[] {
  const q = query.trim().toLowerCase();
  const rankOf = (text: string): number => {
    const value = text.toLowerCase();
    return value === q ? 0 : value.startsWith(q) ? 1 : value.includes(q) ? 2 : -1;
  };
  const filtered = commands
    .map((command, index) => {
      // 插件指令同名时 name 带隐藏的 `/slug`,菜单只显示 label:按两者中更好的一个排序,
      // 输入显示名算精确匹配,输入完整限定指令也照常命中。
      const ranks = [rankOf(command.name)];
      if (command.kind === 'desktop' && command.label) ranks.push(rankOf(command.label));
      const matched = ranks.filter((r) => r >= 0);
      const rank = q ? (matched.length > 0 ? Math.min(...matched) : -1) : 0;
      const officialPriority = isCindyOfficialSlashCommand(command) ? 0 : 1;
      return { command, index, rank, officialPriority };
    })
    .filter((entry) => entry.rank >= 0)
    .sort((a, b) => (
      a.rank - b.rank
      || a.officialPriority - b.officialPriority
      || a.index - b.index
    ))
    .map((entry) => entry.command);
  return filtered.length > limit ? filtered.slice(0, limit) : filtered;
}

/**
 * 拉三路 IPC, 合并成 UnifiedCommand[]。
 *
 * - 任何一路失败按空列表处理(已在 main 端做 try/catch + 返回 success:false), 不阻塞 palette。
 * - workingDir 为空时 Claude 仍扫描全局 skills。
 * - SSH remote 由 opts.skipAgentSkills 显式禁用扫描,避免读取控制端本机 skills。
 */
type SkillListResult = { success: boolean; skills?: unknown[]; learnRuntime?: true };
type CommandListResult = {
  success: boolean;
  reviewPending?: boolean;
  commands?: unknown[];
  runtimeStatus?: PiPackageCommandRuntimeStatus;
};
interface PendingIpcFlight<T> {
  result: Promise<T>;
  queued: boolean;
}
const pendingDesktopCommands = new WeakMap<object, Map<string, PendingIpcFlight<CommandListResult>>>();
const pendingAgentCommands = new WeakMap<object, Map<string, PendingIpcFlight<CommandListResult>>>();
const pendingSkillLists = new WeakMap<object, Map<string, PendingIpcFlight<SkillListResult>>>();

function loadPendingIpc<T extends { success: boolean }>(
  store: WeakMap<object, Map<string, PendingIpcFlight<T>>>,
  key: string,
  forceReload: boolean,
  load: () => Promise<T>,
): Promise<T> {
  const owner = window.electronAPI;
  let pending = store.get(owner);
  if (!pending) {
    pending = new Map();
    store.set(owner, pending);
  }
  const existing = pending.get(key);
  if (existing && (!forceReload || existing.queued)) return existing.result;
  const generation = getDataOwnerGeneration();
  const start = () => {
    flight.queued = false;
    return isDataOwnerGenerationCurrent(generation) ? load() : Promise.resolve({ success: false } as T);
  };
  const flight: PendingIpcFlight<T> = {
    queued: !!existing,
    result: (existing ? existing.result.then(start) : load()).catch(() => ({ success: false } as T)).finally(() => {
      if (pending.get(key) === flight) pending.delete(key);
    }),
  };
  pending.set(key, flight);
  return flight.result;
}

const SLASH_COMMANDS_CACHE_TTL_MS = 30_000;
const SLASH_COMMANDS_CACHE_MAX = 64;

export interface CachedSlashCommandsEntry {
  commands: UnifiedCommand[];
  piRuntimeStatus?: PiPackageCommandRuntimeStatus;
}

interface StoredSlashCommandsCacheEntry extends CachedSlashCommandsEntry {
  fetchedAt: number;
  deviceId: string | null;
}

const slashCommandCacheByApi = new WeakMap<object, Map<string, StoredSlashCommandsCacheEntry>>();
const slashCommandInvalidationEpochByApi = new WeakMap<object, number>();

function getSlashCommandCache(): Map<string, StoredSlashCommandsCacheEntry> | null {
  const owner = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!owner || typeof owner !== 'object') return null;
  let cache = slashCommandCacheByApi.get(owner);
  if (!cache) {
    cache = new Map();
    slashCommandCacheByApi.set(owner, cache);
  }
  return cache;
}

function getSlashCommandInvalidationEpoch(): number {
  const owner = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!owner || typeof owner !== 'object') return 0;
  return slashCommandInvalidationEpochByApi.get(owner) ?? 0;
}

function advanceSlashCommandInvalidationEpoch(): void {
  const owner = typeof window !== 'undefined' ? window.electronAPI : undefined;
  if (!owner || typeof owner !== 'object') return;
  slashCommandInvalidationEpochByApi.set(owner, getSlashCommandInvalidationEpoch() + 1);
}

export interface SlashCommandCacheLookupOpts {
  contextReady?: boolean;
  skipAgentSkills?: boolean;
  skipAgentCommands?: boolean;
  sessionId?: string;
  allowManagedPiPackagePreview?: boolean;
}

function buildSlashCommandCacheKey(
  ownerGen: ReturnType<typeof getDataOwnerGeneration>,
  hostClientMode: boolean,
  agentKind: AgentKind,
  workingDir: string | null | undefined,
  opts?: SlashCommandCacheLookupOpts,
  deviceId?: string,
): string {
  return JSON.stringify([
    ownerGen.dataOwnerId,
    ownerGen.generation,
    hostClientMode,
    deviceId ?? null,
    agentKind,
    workingDir || null,
    opts?.sessionId ?? null,
    opts?.skipAgentSkills === true,
    opts?.skipAgentCommands === true,
    opts?.allowManagedPiPackagePreview !== false,
  ]);
}

export function peekCachedCommands(
  agentKind: AgentKind,
  workingDir: string | null | undefined,
  opts?: SlashCommandCacheLookupOpts,
  deviceId?: string,
): CachedSlashCommandsEntry | null {
  if (opts?.contextReady === false) return null;
  const cache = getSlashCommandCache();
  if (!cache) return null;
  const ownerGen = getDataOwnerGeneration();
  const key = buildSlashCommandCacheKey(
    ownerGen,
    Boolean(window.electronAPI?.hostClientMode),
    agentKind,
    workingDir,
    opts,
    deviceId,
  );
  const cached = cache.get(key);
  if (!cached) return null;
  if (Date.now() - cached.fetchedAt >= SLASH_COMMANDS_CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return {
    commands: cached.commands,
    ...(cached.piRuntimeStatus ? { piRuntimeStatus: cached.piRuntimeStatus } : {}),
  };
}

export function invalidateSlashCommandCache(scope?: { deviceId?: string | null }): void {
  advanceSlashCommandInvalidationEpoch();
  const cache = getSlashCommandCache();
  if (!cache) return;
  if (!scope || scope.deviceId === undefined) {
    cache.clear();
    return;
  }
  for (const [key, entry] of cache) {
    if (entry.deviceId === scope.deviceId) cache.delete(key);
  }
}

export async function loadAllCommands(
  agentKind: AgentKind,
  workingDir: string | null | undefined,
  opts?: SlashCommandCacheLookupOpts & {
    requireReviewAvailability?: boolean;
    forceReload?: boolean;
    preferWarmCache?: boolean;
    onPiRuntimeStatus?: (status: PiPackageCommandRuntimeStatus) => void;
  },
  deviceId?: string,
): Promise<UnifiedCommand[]> {
  if (opts?.contextReady === false) return [];
  const { maker: api, hostClientMode } = window.electronAPI;
  const ownerGen = getDataOwnerGeneration();
  const invalidationEpoch = getSlashCommandInvalidationEpoch();
  const cacheKey = buildSlashCommandCacheKey(
    ownerGen,
    Boolean(hostClientMode),
    agentKind,
    workingDir,
    opts,
    deviceId,
  );
  const allowCacheRead =
    (Boolean(deviceId) || opts?.preferWarmCache === true)
    && !opts?.forceReload
    && !opts?.requireReviewAvailability;
  if (allowCacheRead) {
    const cache = getSlashCommandCache();
    const cached = cache?.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < SLASH_COMMANDS_CACHE_TTL_MS) {
      if (agentKind === 'pi' && cached.piRuntimeStatus) {
        opts?.onPiRuntimeStatus?.(cached.piRuntimeStatus);
      }
      return cached.commands;
    }
  }
  const sharedTaskGuest = isSharedTaskPeer(deviceId);
  const desktopP: Promise<CommandListResult> = opts?.requireReviewAvailability
    ? api.listDesktopCommands(deviceId ? { deviceId } : undefined).catch(() => ({ success: false }))
    : loadPendingIpc(
        pendingDesktopCommands,
        JSON.stringify([ownerGen, deviceId || null, invalidationEpoch]),
        opts?.forceReload === true,
        () => api.listDesktopCommands(deviceId ? { deviceId } : undefined),
      );
  const builtinP: Promise<CommandListResult> = opts?.skipAgentCommands || sharedTaskGuest
    ? Promise.resolve({ success: true, commands: [] })
    : loadPendingIpc(
        pendingAgentCommands,
        JSON.stringify([
          ownerGen,
          agentKind,
          deviceId || null,
          opts?.sessionId ?? null,
          opts?.allowManagedPiPackagePreview !== false,
          invalidationEpoch,
        ]),
        opts?.forceReload === true,
        () => deviceId
          ? (window.electronAPI.deviceLink.invoke(deviceId, 'maker:list-agent-commands', [
              agentKind,
              ...(
                opts?.sessionId || opts?.allowManagedPiPackagePreview !== undefined || opts?.forceReload !== undefined
                  ? [{
                      ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
                      ...(opts?.allowManagedPiPackagePreview !== undefined
                        ? { allowManagedPiPackagePreview: opts.allowManagedPiPackagePreview }
                        : {}),
                      ...(opts?.forceReload !== undefined ? { forceReload: opts.forceReload } : {}),
                    }]
                  : []
              ),
            ]) as Promise<CommandListResult>)
          : api.listAgentCommands(agentKind, {
              ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
              ...(opts?.allowManagedPiPackagePreview !== undefined
                ? { allowManagedPiPackagePreview: opts.allowManagedPiPackagePreview }
                : {}),
              ...(opts?.forceReload !== undefined ? { forceReload: opts.forceReload } : {}),
            }),
      );
  const shouldLoadSkills = !opts?.skipAgentSkills && !sharedTaskGuest;
  const skillParams = {
    ...(workingDir ? { workingDir } : {}),
    ...(opts?.forceReload !== undefined ? { forceReload: opts.forceReload } : {}),
    ...(opts?.sessionId ? { sessionId: opts.sessionId } : {}),
  };
  const skillP: Promise<SkillListResult> = shouldLoadSkills
    ? loadPendingIpc(
        pendingSkillLists,
        JSON.stringify([
          getDataOwnerGeneration(),
          agentKind,
          deviceId || null,
          workingDir || null,
          opts?.sessionId ?? null,
          invalidationEpoch,
        ]),
        opts?.forceReload === true,
        () => deviceId
          ? (window.electronAPI.deviceLink.invoke(deviceId, 'maker:list-agent-skills', [
              agentKind,
              skillParams,
            ]) as Promise<SkillListResult>)
          : api.listAgentSkills(agentKind, skillParams),
      )
    : Promise.resolve({ success: true, skills: [] });

  const [desktopRes, builtinRes, skillRes] = await Promise.all([desktopP, builtinP, skillP]);
  if (opts?.requireReviewAvailability && (!desktopRes.success || desktopRes.reviewPending || !Array.isArray(desktopRes.commands))) throw new Error('Review capability unavailable');
  if (agentKind === 'pi' && builtinRes.runtimeStatus) {
    opts?.onPiRuntimeStatus?.(builtinRes.runtimeStatus);
  }

  const rawDesktop = (desktopRes.success && desktopRes.commands ? desktopRes.commands : []) as UnifiedCommand[];
  const skills = (skillRes.success && skillRes.skills ? skillRes.skills : []) as UnifiedCommand[];
  const agentSkill = hostClientMode && !deviceId && skillRes.learnRuntime !== true
    ? skills.filter((command) =>
        command.name.toLowerCase() !== 'learn' || !isCindyOfficialSlashCommand(command))
    : skills;
  const hasAvailableLearnSkill = agentSkill.some((command) => (
    command.name.toLowerCase() === 'learn' && !isSlashCommandUnavailable(command)
  ));
  const desktop = shouldLoadSkills && hasAvailableLearnSkill
    ? rawDesktop.filter((command) => command.name !== 'learn')
    : rawDesktop;
  const agentBuiltin = (builtinRes.success && builtinRes.commands ? builtinRes.commands : []) as UnifiedCommand[];
  const merged = mergeCommands(desktop, agentBuiltin, agentSkill);
  if (!skillRes.success) rostersWithUnreadSkills.add(merged);
  if (
    isDataOwnerGenerationCurrent(ownerGen)
    && getSlashCommandInvalidationEpoch() === invalidationEpoch
    && desktopRes.success
    && builtinRes.success
    && skillRes.success
    && !(agentKind === 'pi' && builtinRes.runtimeStatus === 'pending')
  ) {
    const cache = getSlashCommandCache();
    if (cache) {
      cache.delete(cacheKey);
      cache.set(cacheKey, {
        fetchedAt: Date.now(),
        deviceId: deviceId ?? null,
        commands: merged,
        ...(agentKind === 'pi' && builtinRes.runtimeStatus ? { piRuntimeStatus: builtinRes.runtimeStatus } : {}),
      });
      if (cache.size > SLASH_COMMANDS_CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
    }
  }
  return merged;
}

/**
 * A Pi runtime catalog may finish after the palette/dispatch snapshot was
 * created. Recheck desktop hits before executing them so a newly loaded
 * same-name project skill keeps command ownership.
 */
export async function reconcilePiRuntimeCommandForDispatch(params: {
  agentKind: AgentKind;
  sessionId?: string;
  commandName: string;
  commands: UnifiedCommand[];
  reload: () => Promise<UnifiedCommand[]>;
}): Promise<{ command: UnifiedCommand | undefined; commands: UnifiedCommand[] }> {
  const findCommand = (commands: UnifiedCommand[]) => commands.find(
    (command) => command.name.toLowerCase() === params.commandName.toLowerCase(),
  );
  const current = findCommand(params.commands);
  const shouldReload = !current
    || current.kind === 'desktop'
    || isSlashCommandUnavailable(current);
  if (params.agentKind !== 'pi' || !params.sessionId || !shouldReload) {
    return { command: current, commands: params.commands };
  }
  try {
    const refreshed = await params.reload();
    const refreshedCommand = findCommand(refreshed);
    return refreshedCommand || !current
      ? { command: refreshedCommand, commands: refreshed }
      : { command: current, commands: params.commands };
  } catch {
    return { command: current, commands: params.commands };
  }
}

export async function reconcilePiRuntimeCommandForDispatchWithRetry(params: {
  agentKind: AgentKind;
  sessionId?: string;
  commandName: string;
  commands: UnifiedCommand[];
  reload: () => Promise<UnifiedCommand[]>;
  prepareRuntime?: () => Promise<void>;
  retryDelaysMs?: readonly number[];
  sleep?: (delayMs: number) => Promise<void>;
}): Promise<{ command: UnifiedCommand | undefined; commands: UnifiedCommand[] }> {
  if (params.agentKind !== 'pi' || !params.sessionId) {
    return reconcilePiRuntimeCommandForDispatch(params);
  }
  const retryDelaysMs = params.retryDelaysMs ?? PI_RUNTIME_SKILL_RETRY_DELAYS_MS;
  const sleep = params.sleep ?? ((delayMs: number) => new Promise<void>(
    (resolve) => window.setTimeout(resolve, delayMs),
  ));
  const current = params.commands.find(
    (command) => command.name.toLowerCase() === params.commandName.toLowerCase(),
  );
  const mayStillBeLoading = params.prepareRuntime !== undefined
    || (current !== undefined && isSlashCommandUnavailable(current));
  const shouldPrepareRuntime = !current
    || current.kind === 'desktop'
    || isSlashCommandUnavailable(current);
  if (
    params.agentKind === 'pi'
    && params.sessionId
    && params.prepareRuntime
    && shouldPrepareRuntime
  ) {
    await params.prepareRuntime();
  }
  let result = await reconcilePiRuntimeCommandForDispatch(params);
  for (const delayMs of retryDelaysMs) {
    const shouldRetry = result.command === undefined
      ? mayStillBeLoading
      : isSlashCommandUnavailable(result.command)
        || (
          result.command.kind === 'desktop'
          && hasShadowedUnavailableSkill(result.commands, params.commandName)
        );
    if (!shouldRetry) return result;
    await sleep(delayMs);
    result = await reconcilePiRuntimeCommandForDispatch({
      ...params,
      commands: result.commands,
    });
  }
  return result;
}

/**
 * Dispatch context —— 调用方(handleSend)透传 session 上下文给 main。
 * desktop 命令的 execute 拿到这些信息决定怎么响应。
 */
export interface DispatchContext {
  sessionId?: string;
  remoteHostId?: string;
  workingDir?: string;
  /** `/name args...` 中 name 后面的剩余文本; 没有则空串。 */
  args?: string;
  /** device-link 远程会话的归属设备 id(本机会话缺省)。main 侧 /goal /learn /cmd
   *  据此把业务体经隧道路由到被控端执行。 */
  deviceId?: string;
}

/**
 * Dispatch 一条命中的命令 ——
 *   - 'desktop'        → executeDesktopCommand IPC, 不 send 给 agent
 *   - 'agent-builtin'  → 调 sendToAgent 把 `/name args` 当 prompt 前缀发出去
 *   - 'agent-skill'    → 同 agent-builtin
 *
 * 返回 'handled-locally' 表示已处理(调用方应阻止默认 send 行为);
 * 返回 'forward-to-agent' 表示让调用方继续走默认 send 路径。
 */
export type DispatchResult = 'handled-locally' | 'forward-to-agent';

export async function dispatchCommand(
  cmd: UnifiedCommand,
  ctx: DispatchContext,
): Promise<DispatchResult> {
  if (cmd.kind === 'desktop') {
    try {
      await window.electronAPI.maker.executeDesktopCommand(cmd.name, {
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
        ...(ctx.workingDir ? { workingDir: ctx.workingDir } : {}),
        ...(ctx.args ? { args: ctx.args } : {}),
        ...(ctx.deviceId ? { deviceId: ctx.deviceId } : {}),
        ...(ctx.remoteHostId ? { remoteHostId: ctx.remoteHostId } : {}),
      });
    } catch (err) {
      log.warn(
        `executeDesktopCommand /${cmd.name} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return 'handled-locally';
  }
  // agent-builtin / agent-skill —— 让调用方把原文 send 出去, 自己不动
  return 'forward-to-agent';
}
