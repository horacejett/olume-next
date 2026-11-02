/** 固定v121完整桌面manage入口和手机消费者；原生UI/导航不在此最小宿主中运行。 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const raw = execFileSync(
  "git",
  ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
  { cwd: source, encoding: "utf8" },
);
const start = raw.indexOf("    manage: input =>"),
  end = raw.indexOf("    status: async", start);
if (start < 0 || end < start) throw Error("原管理入口边界不匹配");
const output = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export {subscribeChatServer} from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerSubscription.ts"))};
export {createConversationListState} from '@cindy/maker-shared/chatConversationList';
import {createConversationListState} from '@cindy/maker-shared/chatConversationList';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
export function desktopListManage(api, personalList=createConversationListState(), supportsListRemoval=true) {
 const id=z.string().uuid(),changed=()=>{};
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 // 本宿主只提供已是server UUID的路由，不模拟旧本地群迁移。
 const resolveGroup=async room=>id.parse(room);
 return {${raw.slice(start, end)}};
}
`,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  plugins: [pinnedClient(source, baseline)],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  ".codex-audit/conversation-list-consumer.mjs",
  output.outputFiles![0]!.text,
);
console.log("已生成固定原桌面manage与完整手机列表消费者。");
