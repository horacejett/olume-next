/** 固定原计划入口和完整laneSetup异步块，IO宿主使用合成目录与内存元数据。 */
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
function between(from: string, to: string) {
  const a = raw.indexOf(from),
    b = raw.indexOf(to, a + from.length);
  if (a < 0 || b < a) throw Error("原计划入口边界不匹配");
  return raw.slice(a, b);
}
const fragments = [
  between("  function managementActor(", "  function localBot("),
  between("  function planView(", "  /**\n   * 分工 started here"),
  between(
    "  async function openWrittenPlan(",
    "  async function validateExecutionAuthority(",
  ),
  between("  async function claim(actorId:", "  /**\n   * A busy companion"),
];
const lane = between(
  "      const laneSetup = (async () => {",
  "      const contextRead = (async () => {",
);
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {z} from 'zod'; import {randomUUID} from 'node:crypto';
export {draftPlanSteps} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/botGroupDivision.ts"))};
export {createChatServerClient} from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export function desktop(deps){
 const {api,selfId,actors}=deps,id=z.string().uuid(),current=()=>true,intent={},planIntents={get:()=>intent};
 const localBot=()=>undefined,startedHere=()=>false,markStartedHere=()=>{},changed=()=>{};
 const groupRoom=async room=>room,replacePlanIntent=async()=>{},recentSnapshot=room=>api('/conversations/'+room+'/snapshot');
 const settleExplicitRequest=async()=>{throw Error('计划创建失败');};
 const executorId='original-shared-plan',directRoomClaims=false;let memberJoinedClaims=false;
 class ChatResponseError extends Error {}
 ${fragments.join("\n")}
 return {openWrittenPlan:(s,id,request,steps)=>openWrittenPlan(s,id,request,steps,intent),actPlan,claim,updateExecution,planView};
}
export async function setupLane(input){
 const {execution,s,plan,source,bot,deps,workspaces}=input,run={execution};
 const current=()=>true,running=new Map([[execution.id,run]]),metadata=new Map([[s.room.id,Promise.resolve()]]);
 const getDbClient=()=>({drizzle:{insert:()=>({values:()=>({onConflictDoNothing:async()=>{}})})}}),botGroupMembers={};
 const planRead=Promise.resolve([plan]),sourceRead=Promise.resolve(source);
 const registerGroupToolAuthority=(_id,authority)=>{run.authority=authority;return ()=>{};};
 const validateExecutionAuthority=()=>{throw Error('此宿主通过独立原授权消费者验证');};
 const botGroupRuntimeFailureCode=value=>value.code;
 ${lane}
 return {lane:await laneSetup,run};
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
  ".codex-audit/shared-plans-consumer.mjs",
  result.outputFiles![0]!.text,
);
console.log("已生成固定原计划入口、执行协议、完整laneSetup与手机消费者。");
