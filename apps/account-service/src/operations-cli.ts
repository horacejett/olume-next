import { runOperation } from "./operations.ts";

try {
  // 仅输出运行结果与非敏感标识，不打印 env、用户身份或绝对数据路径。
  console.info(JSON.stringify(runOperation(process.argv.slice(2), process.env)));
} catch {
  console.error("账户服务离线操作失败。请核对配置、存储密钥、实例锁与备份文件；原始数据不自动删除。");
  process.exitCode = 1;
}
