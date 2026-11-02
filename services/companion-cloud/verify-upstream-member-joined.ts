/** 固定原入群触发校验、能力协商和notice分支；外层只提供合成IO。 */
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
function slice(start: string, end: string) {
  const a = raw.indexOf(start),
    b = raw.indexOf(end, a);
  if (a < 0 || b < a) throw Error("原入群代码边界不匹配");
  return raw.slice(a, b);
}
const triggerSchema = slice(
  "const memberJoinedTrigger =",
  "type ExecutionContext",
);
const ordinary = slice(
  "const ordinaryExecution =",
  "/** Realtime change types",
);
const context = slice(
  "      z.object({ access_mode:",
  "      const roomId = execution.conversation_id;",
);
const trustedSource = slice(
  "      let eventSource: Message | undefined;",
  "      if (!current() || running.get(execution.id) !== run) throw new Error('STALE_EXECUTOR');",
);
const claim = slice(
  "  async function claim(actorId:",
  "  /**\n   * A busy companion",
);
const systemView = slice(
  "    // Only the server-owned origin establishes a system event.",
  "    const notice = m.origin === 'integration'",
);
const prompt = slice(
  "        run.context.kind === 'member.joined'\n",
  "        ...(thread ? [",
);
const payload = slice(
  "          pending.payload = terminal.outcome === 'error'",
  "\n        }",
);
const update = slice(
  "  async function updateExecution(run:",
  "  async function validateExecutionAuthority",
);
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {z} from 'zod';
import {randomUUID} from 'node:crypto';
import {untrustedJsonBlock} from ${JSON.stringify(path.join(source, "apps/desktop/src/shared/untrustedPrompt.ts"))};
import {isBotGroupNoReplyText,botGroupRuntimeFailureDetail} from '@cindy/maker-shared/botGroupChat';
export {createChatServerClient,chatGroupView,chatRoomRow} from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
const id=z.string().uuid();
${triggerSchema}
${ordinary}
export async function readJoinedTrigger(execution,api){
 const run={execution};
 ${context}
 const trigger=run.context.kind==='member.joined'?run.context.trigger:undefined;
 const eventSourceRead=trigger?api('/conversations/'+execution.conversation_id+'/messages/'+trigger.messageId):undefined;
 ${trustedSource}
 return {context:run.context,source:eventSource};
}
export class ChatResponseError extends Error {constructor(code,status){super(code);this.status=status;}}
export function eventClaimClient(api,executorId){
 let memberJoinedClaims=true,directRoomClaims=true;
 ${claim}
 return {claim,reconnect:()=>{memberJoinedClaims=true;}};
}
export function systemMessageView(m){
 const displayText=m=>m.content.map(block=>block.text??block.fallback??'').join('\\n');
 ${systemView}
 return null;
}
export function eventPrompt(trigger){const run={context:{kind:'member.joined',trigger}};return [${prompt}].join('\\n');}
export async function completeJoined(api,executorId,execution,terminal){
 const run={execution,context:{kind:'member.joined'}},pending={},text=terminal.resultText,contentText=text,files=[],singleSpeaker=false;
 ${payload}
 ${update}
 return updateExecution(run,terminal.outcome==='error'?'fail':'complete',pending.payload);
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
  ".codex-audit/member-joined-consumer.mjs",
  result.outputFiles![0]!.text,
);
console.log("已生成固定原入群校验、协议协商、系统notice和完整手机消费者。");
