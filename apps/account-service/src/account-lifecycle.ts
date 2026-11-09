import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ACCOUNT_STATE_VERSION, ServiceError, type Region, type ServiceState } from "./contracts.ts";
import { createPasswordCredential, normalizeLogin } from "./passwords.ts";
import { readPreflightConfig } from "./preflight.ts";
import { prepareState } from "./state-migration.ts";
import { stateSchema } from "./state-schema.ts";
import { lockDirectory, sealState, unsealState, writeAtomic } from "./store.ts";
import { changeAccountStatus } from "./account-status.ts";

const createInput = z.object({
  login: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
  displayName: z.string().trim().min(1).max(80)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
}).strict();
const revokeInput = z.object({ accountId: z.string().uuid() }).strict();

async function readInput(stdin: AsyncIterable<Uint8Array | string>): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stdin) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 4096) throw new ServiceError("ACCOUNT_OPERATION_INPUT_TOO_LARGE");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function createAccount(state: ServiceState, input: z.infer<typeof createInput>, region: Region) {
  const login = normalizeLogin(input.login);
  if (Object.values(state.accounts).some((account) => account.passwordCredential?.login === login))
    throw new ServiceError("LOGIN_NAME_UNAVAILABLE", 409);
  const credential = await createPasswordCredential(login, input.password, Date.now());
  const accountId = randomUUID();
  if (Object.hasOwn(state.accounts, accountId)) throw new ServiceError("ACCOUNT_ID_COLLISION", 409);
  state.accounts[accountId] = {
    status: "active", statusChangedAt: Date.now(),
    region, loginIdentities: [], passwordCredential: credential, displayNameSet: true,
    membership: {
      id: randomUUID(), passportId: randomUUID(), kind: "personal", role: "owner",
      displayName: input.displayName, email: null, orgId: null, orgName: null,
    },
  };
  return accountId;
}

/** 仅停机操作已初始化的同区域当前格式，不自动迁移旧库或覆盖凭据。 */
export async function runAccountLifecycleOperation(args: string[], stdin: AsyncIterable<Uint8Array | string>) {
  const command = args[0];
  if (args.length !== 2 || !["account-create", "account-revoke-sessions", "account-disable", "account-enable"].includes(command))
    throw new Error("用法：account-create/account-revoke-sessions/account-disable/account-enable <配置绝对路径>；JSON 从标准输入管道读取");
  const config = readPreflightConfig(args[1]);
  const raw = await readInput(stdin);
  const request = command === "account-create"
    ? { kind: "create", input: createInput.parse(raw) } as const
    : { kind: "existing", input: revokeInput.parse(raw) } as const;
  const file = path.join(config.dataDirectory, "state.enc");
  // 路径配错时不创建空目录；获得锁后仍重新读取，避免依赖锁前快照。
  if (!existsSync(file)) throw new ServiceError("ACCOUNT_OPERATION_REQUIRES_INITIALIZED_STATE", 409);
  const close = lockDirectory(config.dataDirectory);
  try {
    const state = unsealState(readFileSync(file), config.storageKey);
    if (state.version !== ACCOUNT_STATE_VERSION || Object.keys(state.accounts).length === 0)
      throw new ServiceError("ACCOUNT_OPERATION_REQUIRES_INITIALIZED_STATE", 409);
    if (Object.values(state.accounts).some((account) => account.region !== config.region))
      throw new ServiceError("ACCOUNT_OPERATION_REGION_MISMATCH", 409);
    // 复用服务启动的配置一致性校验，丢弃克隆结果，避免离线操作新增或改写部署。
    prepareState(state, config);
    if (request.kind === "create") {
      const accountId = await createAccount(state, request.input, config.region);
      writeAtomic(file, sealState(stateSchema.parse(state), config.storageKey));
      return { operation: command, status: "ok", accountId, region: config.region };
    }
    const { accountId } = request.input;
    if (!Object.hasOwn(state.accounts, accountId)) throw new ServiceError("ACCOUNT_NOT_FOUND", 404);
    if (command === "account-disable" || command === "account-enable") {
      const accountStatus = command === "account-disable" ? "disabled" : "active";
      const { changed, revokedSessionCount, recoveryCodeRevoked } = changeAccountStatus(state, accountId, accountStatus, Date.now());
      if (changed || revokedSessionCount || recoveryCodeRevoked)
        writeAtomic(file, sealState(stateSchema.parse(state), config.storageKey));
      return { operation: command, status: "ok", accountId, region: config.region, accountStatus, revokedSessionCount };
    }
    const account = state.accounts[accountId]!;
    const recoveryCodeRevoked = account.recoveryCodeHash !== undefined;
    delete account.recoveryCodeHash;
    let revokedSessionCount = 0;
    for (const [id, session] of Object.entries(state.sessions)) {
      if (session.accountId !== accountId) continue;
      delete state.sessions[id];
      revokedSessionCount++;
    }
    if (revokedSessionCount || recoveryCodeRevoked)
      writeAtomic(file, sealState(stateSchema.parse(state), config.storageKey));
    return { operation: command, status: "ok", accountId, region: config.region, revokedSessionCount };
  } finally {
    close();
  }
}
