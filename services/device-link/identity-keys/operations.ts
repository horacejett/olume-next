/** 仅离线管理名片专有密钥；不改变账户state、登录签名或cloud.env。 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ACCOUNT_STATE_VERSION } from "../../../apps/account-service/src/contracts.ts";
import { readPreflightConfig } from "../../../apps/account-service/src/preflight.ts";
import {
  lockDirectory,
  unsealState,
} from "../../../apps/account-service/src/store.ts";
import { openIdentityKeyring } from "./keyring.ts";

export async function runIdentityKeyOperation(args: string[]) {
  const [operation, configuration] = args;
  if (args.length !== 2 || !["init", "rotate", "check"].includes(operation!))
    throw Error("用法：init|rotate|check <配置文件绝对路径>");
  const config = readPreflightConfig(configuration!);
  const unlock = lockDirectory(config.dataDirectory);
  let locked = true;
  try {
    const account = unsealState(
      readFileSync(path.join(config.dataDirectory, "state.enc")),
      config.storageKey,
    );
    if (account.version !== ACCOUNT_STATE_VERSION) throw Error("请先由账户服务完成账户状态迁移");
    const ring = await openIdentityKeyring(
      {
        directory: config.dataDirectory,
        storageKey: config.storageKey,
        issuer: config.publicUrl,
        region: config.region,
        assertLocked() {
          if (!locked) throw Error("名片操作未持有实例锁");
        },
      },
      operation === "init",
    );
    if (!ring) {
      if (operation === "rotate") throw Error("名片密钥尚未初始化");
      return { operation, status: "disabled" as const };
    }
    try {
      if (operation === "rotate") await ring.rotate();
      ring.readKeys();
      return { operation, status: "ready" as const, ...ring.summary() };
    } finally {
      ring.close();
    }
  } finally {
    locked = false;
    unlock();
  }
}
