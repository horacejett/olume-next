/** 原测试按固定 Git tree 编译，无断言改写；全为合成网络/假浏览器，不启动原生应用。 */
import path from "node:path";
import { pathToFileURL } from "node:url";
for (const name of [
  "ghostOauthBroker",
  "ghostOauthFlow",
  "ghostOauthAccounts",
]) {
  await import(
    pathToFileURL(
      path.resolve(".codex-audit/oauth-broker/consumers", name + ".test.mjs"),
    ).href
  );
}
