import { runIdentityKeyOperation } from "./operations.ts";
try {
  console.log(
    JSON.stringify(await runIdentityKeyOperation(process.argv.slice(2))),
  );
} catch {
  // 加密/解析错误可能包含敏感输入；CLI只输出固定失败信息。
  console.error(
    "名片密钥操作失败；请检查命令、离线实例锁、当前账户状态及密钥文件完整性。",
  );
  process.exitCode = 1;
}
