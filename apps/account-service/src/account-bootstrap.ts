import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readPreflightConfig } from "./preflight.ts";
import { createPasswordCredential } from "./passwords.ts";
import { ACCOUNT_STATE_VERSION, ServiceError } from "./contracts.ts";
import { emptyState, prepareState } from "./state-migration.ts";
import { stateSchema } from "./state-schema.ts";
import { lockDirectory, sealState, unsealState, writeAtomic } from "./store.ts";

const bootstrapInput = z.object({
  login: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
  displayName: z.string().trim().min(1).max(80)
    .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)),
}).strict();

/** 凭据仅从管道读入；有限输入在持锁前解析，不通过 argv/env 或日志传递。 */
async function readInput(stdin: AsyncIterable<Uint8Array | string>): Promise<unknown> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of stdin) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 4096) throw new ServiceError("BOOTSTRAP_INPUT_TOO_LARGE");
    chunks.push(bytes);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** 仅允许停机空库初始化首个本地身份，不提供注册、覆盖密码或追加管理员的后门。 */
export async function runBootstrapOperation(args: string[], stdin: AsyncIterable<Uint8Array | string>) {
  if (args.length !== 2 || args[0] !== "bootstrap-account")
    throw new Error("用法：bootstrap-account <配置绝对路径>；凭据 JSON 从标准输入管道读取");
  const config = readPreflightConfig(args[1]);
  const input = bootstrapInput.parse(await readInput(stdin));
  const close = lockDirectory(config.dataDirectory);
  try {
    const file = path.join(config.dataDirectory, "state.enc");
    const original = existsSync(file) ? unsealState(readFileSync(file), config.storageKey) : emptyState();
    if (original.version !== ACCOUNT_STATE_VERSION)
      throw new ServiceError("BOOTSTRAP_REQUIRES_CURRENT_EMPTY_STATE", 409);
    if (Object.keys(original.accounts).length || Object.keys(original.sessions).length || Object.keys(original.bindings).length)
      throw new ServiceError("BOOTSTRAP_REQUIRES_EMPTY_STATE", 409);
    const state = prepareState(original, config);
    const credential = await createPasswordCredential(input.login, input.password, Date.now());
    state.accounts[randomUUID()] = {
      status: "active", statusChangedAt: Date.now(),
      region: config.region,
      loginIdentities: [],
      passwordCredential: credential,
      displayNameSet: true,
      membership: {
        id: randomUUID(), passportId: randomUUID(), kind: "personal", role: "owner",
        displayName: input.displayName, email: null, orgId: null, orgName: null,
      },
    };
    // 复用当前格式加密和原子持久化；全部校验成功前不写状态或迁移旧库。
    writeAtomic(file, sealState(stateSchema.parse(state), config.storageKey));
    return { operation: "bootstrap-account", status: "ok", region: config.region, localAccountCreated: true };
  } finally {
    close();
  }
}
