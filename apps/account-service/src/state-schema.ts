import { z } from "zod";
import { ACCOUNT_STATE_VERSION, type LoginIdentity, type PasswordCredential, type ServiceState } from "./contracts.ts";
import { membershipSchema } from "@cindy/auth-client";
import { supportsRecovery } from "./account-status.ts";

// V1 历史合同保持原样，新版本只追加独立 schema。
export const legacyStateSchema = z.object({
  version: z.literal(1),
  accounts: z.record(
    z.string(),
    z.object({
      membership: membershipSchema,
      gateway: z.object({
        id: z.number().int().positive(),
        username: z.string(),
        displayName: z.string(),
        cookie: z.string(),
        apiKey: z.string(),
      }),
    }),
  ),
  sessions: z.record(
    z.string(),
    z.object({
      id: z.string(),
      accountId: z.string(),
      deviceId: z.string(),
      issuer: z.string().url(),
      expiresAt: z.number(),
      refreshHash: z.string(),
      inferenceToken: z.string(),
      previousRefreshHash: z.string().optional(),
      previousRefreshUntil: z.number().optional(),
      rotatedTokens: z
        .object({ accessToken: z.string(), refreshToken: z.string() })
        .optional(),
    }),
  ),
});

export const deploymentSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/),
  url: z.string().url(),
});

const legacyStateSchemaV2Base = z.object({
  version: z.literal(2),
  accounts: z.record(z.string().uuid(), z.object({
    membership: membershipSchema,
    region: z.enum(["cn", "global"]),
    displayNameSet: z.boolean().optional(),
  })),
  deployments: z.record(z.string(), deploymentSchema),
  bindings: z.record(z.string().uuid(), z.object({
    id: z.string().uuid(),
    accountId: z.string().uuid(),
    deploymentId: deploymentSchema.shape.id,
    gateway: legacyStateSchema.shape.accounts.valueType.shape.gateway,
  })),
  sessions: z.record(z.string(), legacyStateSchema.shape.sessions.valueType.extend({
    accountId: z.string().uuid(),
    bindingId: z.string().uuid(),
    legacySubject: z.string().optional(),
    legacyAccessUntil: z.number().optional(),
  })),
  migratedAt: z.number().optional(),
});
export const legacyStateSchemaV2 = legacyStateSchemaV2Base.superRefine(validateReferences);

function validateReferences(
  state: Pick<ServiceState, "bindings" | "deployments" | "sessions"> & { accounts: Record<string, unknown> },
  context: z.RefinementCtx,
) {
  const linkedUsers = new Set<string>();
  const linkedAccounts = new Set<string>();
  const invalid = () => context.addIssue({ code: "custom", message: "账户状态引用或绑定唯一性无效" });
  for (const [id, deployment] of Object.entries(state.deployments)) {
    if (id !== deployment.id) invalid();
  }
  for (const [id, binding] of Object.entries(state.bindings)) {
    const userKey = JSON.stringify([binding.deploymentId, binding.gateway.id]);
    const accountKey = JSON.stringify([binding.deploymentId, binding.accountId]);
    if (id !== binding.id || !state.accounts[binding.accountId] ||
        !Object.hasOwn(state.deployments, binding.deploymentId) ||
        linkedUsers.has(userKey) || linkedAccounts.has(accountKey)) invalid();
    linkedUsers.add(userKey);
    linkedAccounts.add(accountKey);
  }
  for (const [id, session] of Object.entries(state.sessions)) {
    const binding = session.bindingId ? state.bindings[session.bindingId] : undefined;
    // 被替换绑定的旧会话仍能访问身份/退出，但不再获得推理权限。
    if (id !== session.id || !state.accounts[session.accountId] ||
        (binding && binding.accountId !== session.accountId)) invalid();
    if ((session.legacySubject === undefined) !== (session.legacyAccessUntil === undefined)) invalid();
  }
}

// V3 把认证身份与模型绑定分开；旧二进制必须拒绝读取，不能静默丢掉固定登录身份。
export const legacyStateSchemaV3 = z.object({
  ...legacyStateSchemaV2.shape,
  version: z.literal(3),
  accounts: z.record(z.string().uuid(), z.object({
    membership: membershipSchema,
    region: z.enum(["cn", "global"]),
    displayNameSet: z.boolean().optional(),
    loginIdentities: z.array(z.object({
      deploymentId: deploymentSchema.shape.id,
      gatewayUserId: z.number().int().positive(),
    })),
  })),
  sessions: z.record(z.string(), legacyStateSchemaV2.shape.sessions.valueType.extend({
    bindingId: z.string().uuid().nullable(),
  })),
}).superRefine(validateReferences).superRefine(validateLoginIdentities);

function validateLoginIdentities(
  state: Pick<ServiceState, "deployments"> & { accounts: Record<string, { loginIdentities: LoginIdentity[] }> },
  context: z.RefinementCtx,
) {
  const identities = new Set<string>();
  const invalid = () => context.addIssue({ code: "custom", message: "登录身份唯一性无效" });
  for (const account of Object.values(state.accounts)) {
    for (const identity of account.loginIdentities) {
      const key = JSON.stringify([identity.deploymentId, identity.gatewayUserId]);
      if (!Object.hasOwn(state.deployments, identity.deploymentId) || identities.has(key)) invalid();
      identities.add(key);
    }
  }
}

// V4 单独标记密码字段，V3 不能静默忽略后覆盖持久凭据。
export const legacyStateSchemaV4 = z.object({
  ...legacyStateSchemaV3.shape,
  version: z.literal(4),
  accounts: z.record(z.string().uuid(), legacyStateSchemaV3.shape.accounts.valueType.extend({
    passwordCredential: z.object({
      login: z.string().regex(/^[a-z0-9][a-z0-9._-]{2,63}$/),
      revision: z.string().uuid(),
      algorithm: z.literal("scrypt-v1"),
      salt: z.string().regex(/^[a-f0-9]{32}$/),
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      createdAt: z.number().finite(),
    }).optional(),
  })),
}).superRefine(validateReferences).superRefine(validateLoginIdentities).superRefine(validatePasswordLogins);

function validatePasswordLogins(
  state: { accounts: Record<string, { passwordCredential?: PasswordCredential }> },
  context: z.RefinementCtx,
) {
  // 固定认证锚点与密码登录名分别保持唯一，不重复解析整个历史状态。
  const logins = new Set<string>();
  for (const account of Object.values(state.accounts)) {
    const login = account.passwordCredential?.login;
    if (!login) continue;
    if (logins.has(login)) context.addIssue({ code: "custom", message: "登录名重复" });
    logins.add(login);
  }
}

// V5 的停用语义必须显式存在；旧 loader 因版本拒绝，不能丢字段后恢复账户权限。
export const legacyStateSchemaV5 = z.object({
  ...legacyStateSchemaV4.shape,
  version: z.literal(5),
  accounts: z.record(z.string().uuid(), legacyStateSchemaV4.shape.accounts.valueType.extend({
    status: z.enum(["active", "disabled"]),
    statusChangedAt: z.number().finite().int().nonnegative(),
  })),
}).superRefine(validateReferences).superRefine(validateLoginIdentities).superRefine(validatePasswordLogins);

// V6 隔离恢复凭据，旧二进制不能剥离字段后继续写入。
export const stateSchema = z.object({
  ...legacyStateSchemaV5.shape,
  version: z.literal(ACCOUNT_STATE_VERSION),
  accounts: z.record(z.string().uuid(), legacyStateSchemaV5.shape.accounts.valueType.extend({
    recoveryCodeHash: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  }).superRefine((account, context) => {
    if (account.recoveryCodeHash !== undefined && !supportsRecovery(account))
      context.addIssue({ code: "custom", message: "恢复码仅支持活跃的纯本地个人密码账户" });
  })),
}).superRefine(validateReferences).superRefine(validateLoginIdentities).superRefine(validatePasswordLogins);

export const storedStateSchema = z.union([
  legacyStateSchema, legacyStateSchemaV2, legacyStateSchemaV3, legacyStateSchemaV4,
  legacyStateSchemaV5, stateSchema,
]);
