import { desktopMakerLogger } from './logger-adapter.js';
import { readSessionContextWindowBudget } from './session-context-budget-store.js';
import { createSessionContextBudget, type SessionContextBudgetOpts } from './sessionContextBudgetCore.js';
import type { SessionContextWindowBounds } from '../../shared/sessionContextWindowBounds.js';
import { isCodexGatewayWireModel, type AgentKind, type Catalog, type Effort } from '@cindy/model-providers';

import { desktopCodexAuthAdapter, readClaudeApiKey } from './auth-adapters.js';
import { hasClaudeNativeLogin } from './claude-native-auth.js';
import { gatewayDefaultRouteDecision } from './provider-route.js';
import { resolveModelContextProviderId, resolveVerifiedContextWindow } from './catalog-to-descriptors.js';
import { readModelContextLimit } from './model-context-limit-store.js';

/** Shared settings identity for startup, refresh and history protection of implicit routes. */
export function resolveDesktopModelContextProviderId(
  catalog: Pick<Catalog, 'providers'>,
  agent: AgentKind,
  providerId: string | null | undefined,
  modelId: string,
): string | null {
  const source = resolveModelContextProviderId(catalog, agent, providerId, modelId);
  if (source || providerId) return source;
  // Implicit Claude sessions use the gateway whenever a gateway key exists; only without one
  // do they fall back to the local Claude Code login (same order as the Claude auth adapter).
  // Codex's ordinary implicit models instead inherit subscription-first spawn credentials.
  const defaultSource = agent === 'claude-code'
    ? gatewayDefaultRouteDecision(agent, readClaudeApiKey()) ? 'xd'
      : hasClaudeNativeLogin() ? 'anthropic' : null
    : agent === 'codex'
      ? isCodexGatewayWireModel(modelId) ? 'xd'
        : desktopCodexAuthAdapter.hasCodexOAuthLoginReadOnly() ? 'openai' : 'xd'
      : null;
  return resolveModelContextProviderId(catalog, agent, providerId, modelId, defaultSource);
}

/**
 * Efforts declared by the route this session actually uses. Same-ID models from different
 * providers can declare different efforts; null means the route is unknown or ambiguous.
 */
export function resolveDesktopModelEfforts(
  catalog: Pick<Catalog, 'providers'>,
  agent: AgentKind,
  providerId: string | null | undefined,
  modelId: string,
): readonly Effort[] | null {
  const source = resolveDesktopModelContextProviderId(catalog, agent, providerId, modelId);
  if (!source) return null;
  return catalog.providers.find((provider) => provider.id === source)
    ?.models[agent]?.find((model) => model.id === modelId)?.efforts ?? null;
}

const desktopContextBudget = createSessionContextBudget({
  resolveContextProviderId: (catalog, agent, providerId, modelId) =>
    resolveDesktopModelContextProviderId(catalog, agent, providerId, modelId),
  readSessionContextWindowBudget: (sessionId) => readSessionContextWindowBudget(sessionId),
  logger: { warn: (message, fields) => desktopMakerLogger.warn(message, fields) },
});

export async function readStoredSessionContextWindowBudget(sessionId: string): Promise<number | null> {
  return desktopContextBudget.readStoredSessionContextWindowBudget(sessionId);
}

export async function applySessionContextWindowBudgetToCreateOpts(
  sessionId: string,
  opts: SessionContextBudgetOpts,
  catalog: Pick<Catalog, 'providers'>,
): Promise<void> {
  return desktopContextBudget.applySessionContextWindowBudgetToCreateOpts(sessionId, opts, catalog);
}

export function resolveConfiguredContextWindow(
  catalog: Pick<Catalog, 'providers'>,
  agent: AgentKind,
  providerId: string | null | undefined,
  modelId: string,
  sessionBudget?: number | null | 'required',
  verification?: 'required',
  options?: { ignoreHostModelLimit?: boolean },
): number | null {
  // 旧版历史保护调用仍要求目录已核实，不能把用户设定的工作预算当作真实模型容量。
  if (sessionBudget === 'required') {
    const source = resolveDesktopModelContextProviderId(catalog, agent, providerId, modelId);
    const limit = source ? readModelContextLimit(agent, source, modelId) : null;
    return resolveVerifiedContextWindow(catalog, agent, source, modelId, limit);
  }
  return desktopContextBudget.resolveConfiguredContextWindow(
    catalog, agent, providerId, modelId, sessionBudget, verification, options,
  );
}
export function contextWindowBudgetChangesEffectiveWindow(input: {
  catalog: Pick<Catalog, 'providers'>;
  agent: AgentKind;
  providerId: string | null | undefined;
  modelId: string;
  previous: number | null;
  next: number | null;
  settledElsewhere?: boolean;
}): boolean {
  return desktopContextBudget.contextWindowBudgetChangesEffectiveWindow(input);
}

export function resolveSessionContextWindowBounds(input: {
  catalog: Pick<Catalog, 'providers'>;
  agent: AgentKind;
  providerId: string | null | undefined;
  modelId: string;
  budget?: number | null;
  budgetCustomized?: boolean;
}): SessionContextWindowBounds {
  return desktopContextBudget.resolveSessionContextWindowBounds(input);
}
