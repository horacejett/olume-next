/** 固定v121引用消费者与原移动发送测试；产物仅写入忽略的审计目录。 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const read = (file: string) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd: source,
    encoding: "utf8",
  });
const slice = (raw: string, from: string, to: string) => {
  const a = raw.indexOf(from),
    b = raw.indexOf(to, a + from.length);
  if (a < 0 || b < a) throw Error("原引用源码边界不匹配");
  return raw.slice(a, b);
};
const raw = read("apps/desktop/src/main/maker-ipc/chatServer.ts");
const mobile = path.join(source, "apps/mobile/src/chat/chatServerClient.ts");
const shared = path.join(source, "packages/maker-shared/src/botGroupChat.ts");
const audit = path.resolve(".codex-audit");
await mkdir(audit, { recursive: true });
const consumer = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {z} from 'zod';
export {createChatServerClient,chatGroupView} from ${JSON.stringify(mobile)};
import {readBotGroupTaskCard,readBotGroupThreadShareCard,readImportedBotGroupRuntimeFailureCode,readBotGroupQuote,readBotGroupQuoteCard,botGroupMessageSummaryText,botGroupQuoteFromMessage,botGroupQuoteAttachmentName,botGroupQuoteExcerpt} from ${JSON.stringify(shared)};
import {chatGroupMemberName as memberName} from '@cindy/maker-shared/botGroupPresentation';
export {buildBotGroupQuoteCard,resolveBotGroupQuote} from ${JSON.stringify(shared)};
${slice(raw, "const id =", "\n")}
${slice(raw, "const taskCardOf =", "/** What a Bot reads:")}
const displayText=m=>contentText(m,false);
${slice(raw, "const quotedText =", "/** A quote's attachment summary")}
${slice(raw, "const quoteAttachments =", "\n")}
${slice(raw, "function quoteContext(", "\n}")}\n}
export {quoteContext};
export class ChatResponseError extends Error {constructor(code,status){super(code);this.status=status;}}
export function desktop(api,selfId){
const localBot=()=>undefined;
${slice(raw, "  function messageView(", "  /**\n   * When the newest")}
${slice(raw, "  async function quoteSnapshot(", "  // Attachments are independent")}
return {quote:async(room,id,direct=false)=>quoteSnapshot(room,id,api('/conversations/'+room+'/members'),direct)};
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
  path.join(audit, "quote-consumer.mjs"),
  consumer.outputFiles![0]!.text,
);
const tests = read("apps/mobile/src/__tests__/chatServerClient.test.ts");
const fixture = slice(tests, "const id =", "\ndescribe('group list activity'");
const cases = slice(
  tests,
  "  it('sends a fresh quote",
  "  it('reauthorizes and replaces",
);
const original = await build({
  stdin: {
    loader: "ts",
    resolveDir: audit,
    contents: `import {it,expect,vi} from 'vitest';import {createChatServerClient} from './quote-consumer.mjs';\n${fixture}\n${cases}`,
  },
  bundle: false,
  format: "esm",
  write: false,
});
await writeFile(
  path.join(audit, "quote-mobile-original.test.mjs"),
  original.outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "quote-upstream.config.mjs"),
  "export default {test:{include:['.codex-audit/quote-mobile-original.test.mjs']}};\n",
);
console.log("已生成固定原引用消费者与两项移动原断言");
