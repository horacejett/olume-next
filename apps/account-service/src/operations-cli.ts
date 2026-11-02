import { runOperation } from "./operations.ts";
import { runBootstrapOperation } from "./account-bootstrap.ts";

try {
  // 仅输出运行结果与非敏感标识，不打印 env、用户身份或绝对数据路径。
  const args = process.argv.slice(2);
  if (args[0] === "bootstrap-account" && process.stdin.isTTY)
    throw new Error("初始化凭据必须从标准输入管道提供，避免终端回显");
  const result = args[0] === "bootstrap-account"
    ? await runBootstrapOperation(args, process.stdin)
    : runOperation(args, args[0] === "preflight" ? {} : process.env);
  console.info(JSON.stringify(result));
  if (result.status === "blocked") process.exitCode = 2;
} catch {
  console.error("账户服务离线操作失败。请核对配置、存储密钥、实例锁、备份或空库初始化输入；原始数据不自动删除。");
  process.exitCode = 1;
}
