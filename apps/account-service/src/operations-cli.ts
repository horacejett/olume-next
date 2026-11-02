import { runOperation } from "./operations.ts";
import { runBootstrapOperation } from "./account-bootstrap.ts";
import { runAccountLifecycleOperation } from "./account-lifecycle.ts";

async function dispatchOperation(args: string[]) {
  const accountOperation = ["account-create", "account-revoke-sessions", "account-disable", "account-enable"].includes(args[0]);
  if ((accountOperation || args[0] === "bootstrap-account") && process.stdin.isTTY)
    throw new Error("账户操作输入必须从标准输入管道提供，避免终端回显");
  if (accountOperation) return runAccountLifecycleOperation(args, process.stdin);
  if (args[0] === "bootstrap-account") return runBootstrapOperation(args, process.stdin);
  return runOperation(args, args[0] === "preflight" ? {} : process.env);
}

try {
  // 仅输出运行结果与账户 UUID，不打印 env、登录名、凭据或绝对数据路径。
  const args = process.argv.slice(2);
  const result = await dispatchOperation(args);
  console.info(JSON.stringify(result));
  if (result.status === "blocked") process.exitCode = 2;
} catch {
  console.error("账户服务离线操作失败。请核对配置、存储密钥、实例锁、备份或账户操作输入；原始数据不自动删除。");
  process.exitCode = 1;
}
