// Copyright 2026 XD Inc. Apache-2.0。移植自 makecindy/cindy v0.1.206
// apps/host/src/ipc-bindings/maker-mcp.ts。只装配列表和只读预览，不启动工具或访问密钥串。
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { AgentKind } from '@cindy/maker-core';
import { dbToMakerAgentKind } from '../../../desktop/src/shared/agentKindConversion.js';
import { BOT_MODEL_CHAIN_MAX, normalizeBotModelChain, type BotModelRoute } from '../../../desktop/src/shared/botModelChain.js';
import type { CustomMcpListContext, CustomMcpListResult } from '../../../desktop/src/shared/customMcp.js';
import { parseScheduledModelBaseline } from '../../../desktop/src/shared/scheduledModelBaseline.js';
import { isPluginEngineProviderIdShape } from '../../../desktop/src/shared/subscriptionAccounts.js';
import * as schema from '../../../desktop/src/main/localDb/schema.js';
import { buildBotMcpCatalog } from '../../../desktop/src/main/maker-host/botMcpCatalog.js';
import {
  listCustomMcpRuntimeGenerations, listCustomMcpServers, validateCustomMcpConfig,
} from '../../../desktop/src/main/maker-host/custom-mcp-store.js';
import { createBotModelRouteReconciler } from '../../../desktop/src/main/maker-ipc/botModelRouteReconciler.js';
import { CustomMcpProvider } from '../../../desktop/src/main/mcp-integrations/custom-mcp-provider.js';
import { throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';
import type { HostIpcOwnerStamp } from '../host-ipc-registry.js';
import type { startLifecycle } from '../lifecycle.js';

const AGENT_DEVICE_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
const { botProfiles, botProfileVersions, botSessionLinks, sessions } = schema;
type TaskOwner = ReturnType<Awaited<ReturnType<typeof startLifecycle>>['bindTaskOwner']>;
type ListContext = Omit<CustomMcpListContext, 'agentKind'> & { agentKind: AgentKind | 'acp' };
export type HostMcpListResult = CustomMcpListResult & { engineKind?: 'acp' };

function parseListContext(raw: unknown): ListContext | undefined {
  // 实例、账号代次及结构由 service.ts 按共享协议先行校验。
  if (raw === undefined) return undefined;
  const ctx = raw as ListContext;
  if (ctx.modelChain !== undefined) {
    if (ctx.botSessionId === undefined || ctx.modelChain.length === 0 || ctx.modelChain.length > BOT_MODEL_CHAIN_MAX) {
      throwIpcError('INVALID_PARAMS', '外部工具的模型配置无效');
    }
    for (const route of ctx.modelChain) {
      if (route.agentDeviceId != null && !AGENT_DEVICE_ID_RE.test(route.agentDeviceId)) {
        throwIpcError('INVALID_PARAMS', '外部工具的执行设备无效');
      }
    }
    checkModelRoutes(ctx.modelChain);
  }
  return ctx;
}

// 旧版 normalizeBotModelRoute 会将未知引擎映射成 Claude。独立 Host 没有插件路由与模型组
// 选择器，不能假借其他引擎或本机模型接管尚未解析的 BOT 草稿。
function checkModelRoutes(routes: unknown) {
  if (Array.isArray(routes) && routes.some(route =>
    route?.harness === 'acp' || route?.modelGroup || isPluginEngineProviderIdShape(route?.providerId))) {
    throwIpcError('UNSUPPORTED_CAPABILITY', '当前独立 Host 尚不支持该 BOT 路由');
  }
}

// v206 botModelRouteReconciler.savedRuntimeRoute。只取定时任务之前的模型选择，不恢复会话、
// 消耗基线或更改设备。若有待应用的档案版本，仍以最新的 BOT 配置为准。
function savedRuntimeRoute(value: string | null, agentDeviceId: string | null) {
  const baseline = parseScheduledModelBaseline(value);
  if (!baseline || ('pendingBotProfileVersion' in baseline && baseline.pendingBotProfileVersion)) return undefined;
  const { agentKind, model, providerId, effort, fastMode } = baseline;
  checkModelRoutes([{ providerId, modelGroup: 'modelGroupId' in baseline && baseline.modelGroupId }]);
  return { agentKind, model, providerId, effort, fastMode, ...(agentDeviceId ? { agentDeviceId } : {}) };
}

export function bindHostMcpList(owner: TaskOwner, stamp: HostIpcOwnerStamp) {
  const db = drizzle(owner.db, { schema });
  // 只读出当前所有者、当前档案版本下可预览的 BOT 会话。草稿仍走发送时同一个路由选择器。
  const reconciler = createBotModelRouteReconciler({
    ownerEpoch() {
      owner.check();
      return JSON.stringify(stamp);
    },
    apply: async () => { throwIpcError('PERMISSION_DENIED', '预览不能切换模型'); },
    async read(sessionId) {
      const row = db.select({
        capabilitiesJson: botProfileVersions.capabilitiesJson,
        agentKind: sessions.agentKind,
        agentDeviceId: sessions.agentDeviceId,
        model: sessions.model,
        providerId: sessions.providerId,
        effort: sessions.effort,
        fastMode: sessions.fastMode,
        scheduledModelBaseline: sessions.scheduledModelBaseline,
      }).from(botSessionLinks)
        .innerJoin(botProfiles, eq(botProfiles.id, botSessionLinks.botId))
        .innerJoin(botProfileVersions, and(eq(botProfileVersions.botId, botProfiles.id),
          eq(botProfileVersions.version, botProfiles.currentVersion)))
        .innerJoin(sessions, eq(sessions.id, botSessionLinks.sessionId))
        .where(and(eq(botSessionLinks.sessionId, sessionId),
          inArray(botSessionLinks.role, ['canonical', 'group', 'channel', 'thread']),
          isNull(botSessionLinks.archivedAt), inArray(botProfiles.status, ['active', 'paused']),
          eq(sessions.source, 'bot'), eq(sessions.status, 'active')))
        .get();
      if (!row) return null;
      let config: Record<string, unknown> = {};
      try {
        const value: unknown = JSON.parse(row.capabilitiesJson);
        if (value && typeof value === 'object' && !Array.isArray(value)) config = value as Record<string, unknown>;
      } catch { return null; }
      checkModelRoutes(Array.isArray(config.modelChain) ? config.modelChain : [config]);
      const saved = savedRuntimeRoute(row.scheduledModelBaseline, row.agentDeviceId);
      return {
        chain: normalizeBotModelChain(config.modelChain, config),
        current: {
          agentDeviceId: row.agentDeviceId,
          agentKind: dbToMakerAgentKind(row.agentKind),
          model: row.model ?? '',
          providerId: row.providerId,
          effort: row.effort,
          fastMode: row.fastMode,
        },
        // 旧版选择器的 next 只在草稿未更改时生效，与上游只读预览的优先级一致。
        hasRuntimeOverride: !!saved,
        next: saved,
      };
    },
  });

  async function resolveHostBotMcpContext(sessionId: string, draftChain?: BotModelRoute[]) {
    const route = await reconciler.preview(sessionId, draftChain);
    if (!route) throwIpcError('NOT_FOUND', '未找到 BOT 任务');
    const meta = db.select({ remoteHostId: sessions.remoteHostId })
      .from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!meta) throwIpcError('NOT_FOUND', '未找到 BOT 任务');
    return { agentKind: route.agentKind, remoteHostId: meta.remoteHostId };
  }

  return async (rawContext: unknown): Promise<HostMcpListResult> => {
    owner.check();
    const context = parseListContext(rawContext);
    const runtime = context?.botSessionId
      ? await resolveHostBotMcpContext(context.botSessionId, context.modelChain)
      : context ? { agentKind: context.agentKind, remoteHostId: null } : undefined;
    owner.check();
    const servers = await listCustomMcpServers(db);
    owner.check();
    if (!runtime) return { servers };
    const engineKind = runtime.agentKind;
    const agentKind: AgentKind = engineKind === 'acp' ? 'pi' : engineKind;
    // 此 Host 不加载内置工具或 Apps 代理。按直接传输能力预览，不为查询打开网络连接。
    const catalog = buildBotMcpCatalog({
      agentKind,
      remoteHostId: runtime.remoteHostId,
      providers: servers.filter(server => validateCustomMcpConfig(server).ok)
        .map(server => new CustomMcpProvider(server, () => null)),
      builtinNames: [],
      customServers: await listCustomMcpRuntimeGenerations(db),
    });
    owner.check();
    const available = new Set(catalog
      .filter(entry => entry.source === 'custom' && entry.available !== false)
      .map(entry => entry.name));
    return {
      agentKind,
      ...(engineKind === 'acp' ? { engineKind } : {}),
      servers: servers.map(server => ({ ...server, available: available.has(server.id) })),
    };
  };
}
