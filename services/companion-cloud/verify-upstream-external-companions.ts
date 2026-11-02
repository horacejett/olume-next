/** 原五种转让消费者场景及完整手机入口，固定Git源码不使用浮动工作树。 */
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
const actorStart = raw.indexOf("  function managementActor("),
  actorEnd = raw.indexOf("  function localBot(", actorStart);
if (start < 0 || end < start || actorStart < 0 || actorEnd < actorStart)
  throw Error("转让入口边界不匹配");
const mobileHook = execFileSync(
  "git",
  ["show", `${baseline}:apps/mobile/src/chat/useChatServer.ts`],
  { cwd: source, encoding: "utf8" },
);
const headStart = mobileHook.indexOf(
  "const head = api.client.lifecycleCapabilities()",
);
const readyStart = mobileHook.lastIndexOf(
  "ready: async actorId => {",
  headStart,
);
const readyEnd = mobileHook.indexOf("}, reset:", headStart);
if (headStart < 0 || readyStart < 0 || readyEnd < readyStart)
  throw Error("原手机订阅预检边界不匹配");
const setStart = raw.indexOf("    setMembers: input =>"),
  setEnd = raw.indexOf("    deleteGroup:", setStart);
if (setStart < 0 || setEnd < setStart) throw Error("原成员入口边界不匹配");
const stopStart = raw.indexOf("    stopRound: (roomId, scopeInput)"),
  stopEnd = raw.indexOf("    settleLaneTurn:", stopStart);
if (stopStart < 0 || stopEnd < stopStart) throw Error("原停止入口边界不匹配");
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
export class ChatResponseError extends Error {constructor(code,status){super(code);this.status=status;}}
import {chatCursor} from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerSubscription.ts"))};
export function mobileGroupReady(deps) {
 const {api,groupId,request,freshRead,page,identity}=deps;
 return ${mobileHook.slice(readyStart + "ready: ".length, readyEnd + 1)};
}
export function desktopExternal(api,selfId,actors=[]){
 const id=z.string().uuid(),changed=()=>{},resolveGroup=async value=>id.parse(value),groupSnapshot=room=>api('/conversations/'+room+'/snapshot');
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 const safe=result,register=async()=>{};
 const groupRoom=resolveGroup,replacePlanIntent=async()=>{},singleSpeaker=true,recentSnapshot=groupSnapshot;
 const localBot=id=>actors.find(a=>a.id===id),running=new Map(),cancelExecution=async()=>{};
 const actPlan=()=>{throw Error('此最小宿主不执行分工');};
 ${raw.slice(actorStart, actorEnd)}
 return {${raw.slice(start, end)} ${raw.slice(setStart, setEnd)} ${raw.slice(stopStart, stopEnd)}};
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
  ".codex-audit/external-companions-consumer.mjs",
  result.outputFiles![0]!.text,
);
console.log("已生成完整原manage/managementActor与手机消费者。");
