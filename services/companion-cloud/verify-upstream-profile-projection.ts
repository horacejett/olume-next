/** 固定 v121 原资料刷新/发布入口与手机消费者，验证跨账户展示失效通知。 */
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
const publishStart = raw.indexOf("  async function publishActorProfile("),
  publishEnd = raw.indexOf("\n  /**", publishStart);
const refreshStart = raw.indexOf("    refreshProfile: () => result("),
  refreshEnd = raw.indexOf("    manage: input =>", refreshStart);
if (
  publishStart < 0 ||
  publishEnd < publishStart ||
  refreshStart < 0 ||
  refreshEnd < refreshStart
)
  throw Error("原资料入口边界不匹配");
const output = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {createHash} from 'node:crypto';
import {uploadPublicAsset} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/ossPublicUpload.ts"))};
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerSubscription.ts"))};
export function desktopProfile(deps) {
 const {api,net,readMedia,getClientEndpoint,getAccessToken,changed}=deps;
 const companionHome=true,selfDeviceId='a',companion={isShadowed:()=>false,installConfirmed:()=>true},current=()=>true;
 const rooms=new Map(deps.rooms.map(id=>[id,'0'])); let profileRefreshedAt=0;
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 ${raw.slice(publishStart, publishEnd)}
 return {publishActorProfile,${raw.slice(refreshStart, refreshEnd)}};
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
  ".codex-audit/profile-projection-consumer.mjs",
  output.outputFiles![0]!.text,
);
console.log("已生成原资料刷新/发布入口、完整手机投影与订阅消费者。");
