import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { privateDirectory, readConfig } from "./config.ts";
import { emptyState, prepareState } from "./state-migration.ts";
import { lockDirectory, sealState, unsealState, writeAtomic, writeBackup } from "./store.ts";
import { inspectPreflight, readPreflightConfig } from "./preflight.ts";
import { assertRestorePreservesDisabledAccounts } from "./account-status.ts";
import { assertRestorePreservesPasswordCredentials } from "./account-security-restore.ts";
import { invalidateFileLoginFlow, LOGIN_FLOW_DIRECTORY } from "./login-flow.ts";

function backupPath(value: string | undefined): string {
  if (!value || !path.isAbsolute(value)) throw new Error("备份路径必须是仓库外的绝对文件路径");
  return path.join(privateDirectory(path.dirname(value)), path.basename(value));
}

function checkState(config: ReturnType<typeof readConfig>) {
  if (existsSync(path.join(config.dataDirectory, "service.lock")))
    throw new Error("发现实例锁，请先确认服务已停止，不可自动清锁");
  const file = path.join(config.dataDirectory, "state.enc");
  const state = existsSync(file) ? unsealState(readFileSync(file), config.storageKey) : emptyState();
  const prepared = prepareState(state, config);
  return { schemaVersion: state.version, migrationRequired: state.version !== prepared.version };
}

/** 所有运维动作离线执行；不访问网关，也不尝试清除存活或遗留锁。 */
export function runOperation(args: string[], env: NodeJS.ProcessEnv) {
  const [operation, target] = args;
  if (operation === "preflight") {
    if (args.length < 2 || args.length > 3)
      throw new Error("用法：preflight <候选配置绝对路径> [参照配置绝对路径]");
    const config = readPreflightConfig(target);
    const reference = args.length === 3 ? readPreflightConfig(args[2]) : undefined;
    const inspection = inspectPreflight(config, reference);
    // 已知隔离冲突时不再打开候选状态，避免误读参照目录并掩盖具体冲突。
    if (inspection.blockingIssues.length) return { ...inspection, stateCheck: "skipped" };
    return { ...inspection, stateCheck: "checked", ...checkState(config) };
  }
  if (args.length !== (operation === "check" ? 1 : 2) ||
      !["check", "backup", "restore"].includes(operation))
    throw new Error("用法：check | backup <绝对路径> | restore <绝对路径>");
  const config = readConfig(env);
  const file = path.join(config.dataDirectory, "state.enc");
  if (operation === "check") {
    return {
      operation, status: "ok", mode: "single-instance", ...checkState(config),
      region: config.region, deploymentId: config.deployment?.id ?? null, gatewayMode: config.gatewayMode,
      tokenNamespace: config.tokenNamespace, catalogConfigured: !!config.catalog,
    };
  }
  const targetFile = backupPath(target);
  const loginFlowDirectory = path.join(config.dataDirectory, LOGIN_FLOW_DIRECTORY);
  if (targetFile === file || targetFile === loginFlowDirectory || targetFile.startsWith(loginFlowDirectory + path.sep) ||
      targetFile === path.join(config.dataDirectory, "service.lock"))
    throw new Error("备份文件不能覆盖状态、登录交接或实例锁");
  const close = lockDirectory(config.dataDirectory);
  try {
    if (operation === "backup") {
      const bytes = readFileSync(file);
      unsealState(bytes, config.storageKey);
      writeBackup(targetFile, bytes);
      return { operation, status: "ok", encrypted: true };
    }
    const restored = prepareState(unsealState(readFileSync(targetFile), config.storageKey), config);
    const current = existsSync(file) ? unsealState(readFileSync(file), config.storageKey) : undefined;
    assertRestorePreservesDisabledAccounts(current, restored);
    assertRestorePreservesPasswordCredentials(current, restored);
    // 备份可能早于一次退出；恢复不复活旧 access/refresh/inference 凭据。
    restored.sessions = {};
    const rollback = existsSync(file)
      ? path.join(config.dataDirectory, `state.pre-restore-${randomUUID()}.enc`)
      : undefined;
    if (rollback) writeBackup(rollback, readFileSync(file));
    invalidateFileLoginFlow(config.dataDirectory);
    writeAtomic(file, sealState(restored, config.storageKey));
    return { operation, status: "ok", sessionsRevoked: true, rollbackCreated: !!rollback };
  } finally { close(); }
}
