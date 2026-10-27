import { runOperation } from "./operations.ts";

try {
  // 仅输出运行结果与非敏感标识，不打印 env、用户身份或绝对数据路径。
  const args = process.argv.slice(2);
  const result = runOperation(args, args[0] === "preflight" ? {} : process.env);
  console.info(JSON.stringify(result));
  if (result.status === "blocked") process.exitCode = 2;
} catch {
  console.error("账户服务离线操作失败。请核对配置、存储密钥、实例锁与备份文件；原始数据不自动删除。");
  process.exitCode = 1;
}
