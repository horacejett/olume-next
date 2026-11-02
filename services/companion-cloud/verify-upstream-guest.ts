/** 固定原访客工具授权及完整原断言，只替换 Electron 的 OS locale 边界。 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { build, type Plugin } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const audit = path.resolve(".codex-audit");
await mkdir(audit, { recursive: true });
const electronLocale: Plugin = {
  name: "synthetic-os-locale",
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({
      path: "electron",
      namespace: "synthetic-os",
    }));
    build.onLoad({ filter: /.*/, namespace: "synthetic-os" }, () => ({
      contents:
        "export const app={getPreferredSystemLanguages:()=>['en'],getLocale:()=> 'en'};",
      loader: "js",
    }));
  },
};
const plugins = [electronLocale, pinnedClient(source, baseline)];
const original = await build({
  entryPoints: [
    path.join(
      source,
      "apps/desktop/src/main/maker-ipc/__tests__/botGroupToolAuthorization.test.ts",
    ),
  ],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  external: ["vitest"],
  plugins,
});
await writeFile(
  path.join(audit, "guest-original.test.mjs"),
  original.outputFiles![0]!.text,
);
const raw = execFileSync(
  "git",
  ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
  { cwd: source, encoding: "utf8" },
);
const start = raw.indexOf("  async function updateExecution(run:"),
  end = raw.indexOf("  // Compatibility cache", start);
if (start < 0 || end < start) throw Error("原授权函数边界不匹配");
const manageStart = raw.indexOf("    manage: input =>"),
  manageEnd = raw.indexOf("    status: async", manageStart);
if (manageStart < 0 || manageEnd < manageStart)
  throw Error("原管理入口边界不匹配");
const consumer = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
export * from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/botGroupToolAuthorization.ts"))};
export {chatGroupLaneRouteKey,chatGroupThreadRouteKey,chatGroupTalkRouteKey} from '@cindy/maker-shared/botGroupChat';
import {GroupToolAuthorizationError} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/botGroupToolAuthorization.ts"))};
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
export class ChatResponseError extends Error {constructor(code,status){super(code);this.status=status;}}
export function executionAuthority(api,selfId,executorId,run){
 const current=()=>true,running=new Map([[run.execution.id,run]]),recoverableAuth=()=>false;
 ${raw.slice(start, end)}
 return {validate:()=>validateExecutionAuthority(run),end:()=>running.clear()};
}
export function desktopGuestManage(api,selfId){
 const id=z.string().uuid(),changed=()=>{};
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 const groupSnapshot=room=>api('/conversations/'+room+'/snapshot');
 const resolveGroup=async room=>{const s=await groupSnapshot(room);if(s.room.kind!=='group')throw Error('NOT_A_GROUP');return room;};
 return {${raw.slice(manageStart, manageEnd)}};
}
`,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  plugins,
});
await writeFile(
  path.join(audit, "guest-consumer.mjs"),
  consumer.outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "guest-upstream.config.mjs"),
  "export default {test:{include:['.codex-audit/guest-original.test.mjs']}};\n",
);
console.log("已生成原访客授权测试、完整翻译资源和实时租约授权消费者。");
