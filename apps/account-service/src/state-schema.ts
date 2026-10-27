import { z } from "zod";
import type { ServiceState } from "./contracts.ts";
import { membershipSchema } from "@cindy/auth-client";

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
  state: Pick<ServiceState, "accounts" | "bindings" | "deployments" | "sessions"> | z.infer<typeof legacyStateSchemaV2Base>,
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
export const stateSchema = z.object({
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
}).superRefine(validateReferences).superRefine((state, context) => {
  const identities = new Set<string>();
  const invalid = () => context.addIssue({ code: "custom", message: "登录身份唯一性无效" });
  for (const account of Object.values(state.accounts)) {
    for (const identity of account.loginIdentities) {
      const key = JSON.stringify([identity.deploymentId, identity.gatewayUserId]);
      if (!Object.hasOwn(state.deployments, identity.deploymentId) || identities.has(key)) invalid();
      identities.add(key);
    }
  }
});

export const storedStateSchema = z.union([legacyStateSchema, legacyStateSchemaV2, stateSchema]);
