import { z } from "zod";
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

export const stateSchema = z.object({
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
}).superRefine((state, context) => {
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
    const binding = state.bindings[session.bindingId];
    // 被替换绑定的旧会话仍能访问身份/退出，但不再获得推理权限。
    if (id !== session.id || !state.accounts[session.accountId] ||
        (binding && binding.accountId !== session.accountId)) invalid();
    if ((session.legacySubject === undefined) !== (session.legacyAccessUntil === undefined)) invalid();
  }
});

export const storedStateSchema = z.union([legacyStateSchema, stateSchema]);
