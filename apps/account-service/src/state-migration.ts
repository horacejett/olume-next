import { randomUUID } from "node:crypto";
import { ACCOUNT_STATE_VERSION, type GatewayDeployment, type Region, type ServiceState, type StoredState } from "./contracts.ts";
import { deploymentSchema, stateSchema } from "./state-schema.ts";

export interface StoreOptions {
  deployment?: GatewayDeployment;
  region: Region;
  legacyGatewayUrl?: string;
  now?: () => number;
}

export function emptyState(): ServiceState {
  return { version: ACCOUNT_STATE_VERSION, accounts: {}, sessions: {}, bindings: {}, deployments: {} };
}

export function ensureDeployment(state: ServiceState, deployment: GatewayDeployment): void {
  deploymentSchema.parse(deployment);
  const existing = Object.hasOwn(state.deployments, deployment.id)
    ? state.deployments[deployment.id]
    : undefined;
  if (existing && existing.url !== deployment.url)
    throw new Error("网关部署 ID 已绑定其他地址，请使用新的部署 ID 并显式重新绑定账户");
  state.deployments[deployment.id] = { ...deployment };
}

/** 完整构造并校验后由文件层一次提交；失败不修改输入或发布半迁移状态。 */
export function prepareState(input: StoredState, options: StoreOptions): ServiceState {
  if (input.version === ACCOUNT_STATE_VERSION || input.version === 5) {
    const state: ServiceState = { ...structuredClone(input), version: ACCOUNT_STATE_VERSION };
    if (options.deployment) ensureDeployment(state, options.deployment);
    return stateSchema.parse(state);
  }
  const statusChangedAt = (options.now ?? Date.now)();
  if (input.version === 3 || input.version === 4) {
    const state: ServiceState = { ...structuredClone(input), version: ACCOUNT_STATE_VERSION, accounts: {} };
    for (const [id, account] of Object.entries(input.accounts))
      state.accounts[id] = { ...structuredClone(account), status: "active", statusChangedAt };
    if (options.deployment) ensureDeployment(state, options.deployment);
    return stateSchema.parse(state);
  }
  // V2 无历史认证锚点：仅冻结当前事实，升级前须确认其可信，不能恢复曾被换绑的原身份。
  if (input.version === 2) {
    const state: ServiceState = { ...structuredClone(input), version: ACCOUNT_STATE_VERSION, accounts: {} };
    for (const [id, account] of Object.entries(input.accounts)) {
      state.accounts[id] = {
        ...structuredClone(account),
        status: "active", statusChangedAt,
        loginIdentities: Object.values(input.bindings)
          .filter((binding) => binding.accountId === id)
          .map((binding) => ({ deploymentId: binding.deploymentId, gatewayUserId: binding.gateway.id })),
      };
    }
    if (options.deployment) ensureDeployment(state, options.deployment);
    return stateSchema.parse(state);
  }
  const nonempty = Object.keys(input.accounts).length > 0 || Object.keys(input.sessions).length > 0;
  const deployment = options.deployment;
  if (nonempty && (!deployment || options.legacyGatewayUrl !== deployment.url))
    throw new Error("V1 迁移必须通过 OLUME_ACCOUNT_MIGRATE_V1_FROM 明确原网关地址");
  const state = emptyState();
  if (deployment) ensureDeployment(state, deployment);
  const migratedAt = (options.now ?? Date.now)();
  const subjects = new Map<string, { accountId: string; bindingId: string }>();
  for (const [legacyId, account] of Object.entries(input.accounts)) {
    if (!deployment) throw new Error("非空 V1 状态迁移需要明确网关部署");
    if (legacyId !== `${options.region}:${account.gateway.id}`)
      throw new Error("V1 账户区域或网关身份不一致，不能自动迁移");
    const accountId = randomUUID();
    const bindingId = randomUUID();
    subjects.set(legacyId, { accountId, bindingId });
    state.accounts[accountId] = {
      status: "active", statusChangedAt,
      region: options.region,
      loginIdentities: [{ deploymentId: deployment.id, gatewayUserId: account.gateway.id }],
      membership: structuredClone(account.membership),
    };
    state.bindings[bindingId] = {
      id: bindingId, accountId, deploymentId: deployment.id,
      gateway: structuredClone(account.gateway),
    };
  }
  for (const [id, session] of Object.entries(input.sessions)) {
    const subject = subjects.get(session.accountId);
    if (!subject || id !== session.id)
      throw new Error("V1 会话归属无效，不能自动迁移");
    state.sessions[id] = {
      ...structuredClone(session), ...subject,
      legacySubject: session.accountId,
      legacyAccessUntil: Math.min(migratedAt + 3_600_000, session.expiresAt),
    };
  }
  if (nonempty) state.migratedAt = migratedAt;
  return stateSchema.parse(state);
}
