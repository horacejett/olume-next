/** 固定原Thread投影、贴回卡及完整原测试；不运行桌面/手机宿主。 */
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
const shareStart = raw.indexOf("    shareToMain: input =>");
const shareEnd = raw.indexOf("    reply: input =>", shareStart);
if (shareStart < 0 || shareEnd < shareStart)
  throw Error("原Thread入口边界不匹配");
const audit = path.resolve(".codex-audit");
await mkdir(audit, { recursive: true });
const files = [
  [
    "thread-projection-original.test.mjs",
    "apps/desktop/src/main/maker-ipc/__tests__/chatServerThreads.test.ts",
  ],
  [
    "thread-share-original.test.mjs",
    "packages/maker-shared/src/__tests__/botGroupThreadShare.test.ts",
  ],
] as const;
for (const [output, file] of files) {
  const result = await build({
    entryPoints: [path.join(source, file)],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    external: ["vitest"],
    plugins: [pinnedClient(source, baseline)],
  });
  await writeFile(path.join(audit, output), result.outputFiles![0]!.text);
}
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
export {createChatServerClient,chatGroupView} from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export {createChatHistory} from '@cindy/maker-shared/chat-history';
export * from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/chatServerThreads.ts"))};
export {buildBotGroupThreadShareCard,readBotGroupThreadShareCard} from '@cindy/maker-shared/botGroupChat';
import {buildBotGroupThreadShareCard,botGroupThreadShareOperationId} from '@cindy/maker-shared/botGroupChat';
import {chatGroupMemberName as memberName} from '@cindy/maker-shared/botGroupPresentation';
import {isShareableThreadReply,threadPreviewText,threadPreviewAttachments} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/maker-ipc/chatServerThreads.ts"))};
import {z} from 'zod';
export class ChatResponseError extends Error {constructor(code,status){super(code);this.status=status;}}
export function desktopThreadActions(api,selfId){
 const id=z.string().uuid(),changed=()=>{},attachmentName=block=>block.caption??'文件';
 const result=async run=>({ok:true,...await run()});
 const readMessage=(room,id)=>api('/conversations/'+room+'/messages/'+id);
 const groupRoom=async room=>{const snapshot=await api('/conversations/'+room+'/snapshot');if(snapshot.room.kind!=='group')throw Error('NOT_A_GROUP');return room;};
 return {${raw.slice(shareStart, shareEnd)}};
}
`,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  plugins: [pinnedClient(source, baseline)],
});
await writeFile(
  path.join(audit, "thread-consumer.mjs"),
  result.outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "thread-upstream.config.mjs"),
  "export default {test:{include:['.codex-audit/thread-*-original.test.mjs']}};\n",
);
// 固定源码边界也保存到审计目录，方便核对构建没有使用浮动checkout。
await writeFile(
  path.join(audit, "thread-source-commit.txt"),
  execFileSync("git", ["rev-parse", baseline], {
    cwd: source,
    encoding: "utf8",
  }),
);
console.log("已生成完整原Thread投影/贴回测试与原手机消费者。");
