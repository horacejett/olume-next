/** 固定原解散管理、心跳竞态与手机消费者；不启动Electron或原生手机。 */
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
  const start = raw.indexOf(from),
    end = raw.indexOf(to, start + from.length);
  if (start < 0 || end < start) throw Error("原函数边界不匹配");
  return raw.slice(start, end);
}
const output = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {chatErrorDiagnostic} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/chatServerErrors.ts"))};
${between("export class ChatResponseError", "const ATTACHMENT_REFRESH_COALESCE_MS")}
${between("const CHAT_REFRESHABLE_ERROR_CODES", "/** A file this computer")}
const TURN_TIMEOUT_MS=2*60*60*1000;
export function desktopDissolution(api,selfId,abortLane,retirePlanning,supportsDissolve=true){
 const id=z.string().uuid(),executorId='original-executor',current=()=>true,changed=()=>{};
 const running=new Map(),checking=new Set(),recheck=new Set();
 const deps={abortLane},forgetRun=run=>running.delete(run.execution.id);
 const directRoomClaims=true;let memberJoinedClaims=false;
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 const resolveGroup=async room=>id.parse(room);
 const groupSnapshot=async room=>{const s=await api('/conversations/'+room+'/snapshot');if(s.room.kind!=='group')throw Error('CONVERSATION_NOT_FOUND');return s;};
 ${between("  async function updateExecution(", "  async function validateExecutionAuthority(")}
 ${between("  async function cancelExecution(", "  /** Reads one message by ID")}
 ${between("  async function claim(actorId:", "  /**\n   * A busy companion")}
 ${between("  async function checkLease(", "  const heartbeat = setInterval")}
 return {${between("    manage: input =>", "    status: async")}
 claim,track:run=>running.set(run.execution.id,run),has:id=>running.has(id),checkLease};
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
  ".codex-audit/group-dissolution-consumer.mjs",
  output.outputFiles![0]!.text,
);
console.log("已生成原解散manage/心跳与完整手机消费者。");
