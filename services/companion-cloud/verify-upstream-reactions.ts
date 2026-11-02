/** 固定v121的原react/reactors函数与3项原测试；只生成忽略目录中的验收产物。 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供 OLUME_CLIENT_SOURCE 的绝对路径");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const read = (file: string) =>
  execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd: source,
    encoding: "utf8",
  });
const raw = read("apps/desktop/src/main/maker-ipc/chatServer.ts");
const tests = read(
  "apps/desktop/src/main/maker-ipc/__tests__/chatServer.test.ts",
);
const slice = (text: string, from: string, to: string) => {
  const a = text.indexOf(from),
    b = text.indexOf(to, a + from.length);
  if (a < 0 || b < a) throw Error("原源码边界不匹配");
  return text.slice(a, b);
};
const functions = `
import {z} from 'zod'; import {randomUUID} from 'node:crypto';
export {createChatHistory} from '@cindy/maker-shared/chat-history';
import {chatGroupMemberName as memberName} from '@cindy/maker-shared/botGroupPresentation';
export function consumer(api, selfId) {
  ${slice(raw, "const id =", "\n")}
  ${slice(raw, "  const result = async <T>", "  // Bare token,")}
  const missingGroupCode=code=>code, isGroupRoom=room=>room.kind==='group', changed=()=>{};
  async function groupRoom(id) {const s=await api('/conversations/'+id+'/snapshot');if(!isGroupRoom(s.room))throw Error('NOT_A_GROUP');return id;}
  return {${slice(raw, "    react: input =>", "    createInvite: input =>")}};
}
`;
const audit = path.join(root, ".codex-audit");
await mkdir(audit, { recursive: true });
const bundle = await build({
  stdin: { contents: functions, loader: "ts", resolveDir: source },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  plugins: [pinnedClient(source, baseline)],
});
await writeFile(
  path.join(audit, "reaction-consumer.mjs"),
  bundle.outputFiles![0]!.text,
);
const cases = slice(
  tests,
  "  it('lists every reactor by actor ID",
  "  it('an additive invite preserves",
);
await writeFile(
  path.join(audit, "reaction-original.test.mjs"),
  (
    await build({
      stdin: {
        loader: "ts",
        contents: `
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {consumer} from './reaction-consumer.mjs';
const selfId='30000000-0000-4000-8000-000000000001',botId='20000000-0000-4000-8000-000000000001',roomId='10000000-0000-4000-8000-000000000001';
const fixture={handle:vi.fn()};
const response=route=>({body:route==='/me'?{actor:{id:selfId}}:route.endsWith('/snapshot')?{room:{id:roomId,kind:'group'}}:[]});
let service;
beforeEach(()=>{fixture.handle.mockReset();fixture.handle.mockImplementation(response);service={chatServer:consumer(async(route,method='GET',body,actor)=>{const r=await fixture.handle(route,method,body,actor);return r.body;})};});
describe('v121 original reactors cases',()=>{${cases}});
`,
        resolveDir: audit,
      },
      bundle: false,
      format: "esm",
      write: false,
    })
  ).outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "reaction-upstream.config.mjs"),
  "export default {test:{include:['.codex-audit/reaction-original.test.mjs']}};\n",
);
console.log(
  "已生成固定原反应消费者与3项原断言；API/房间夹具为合成依赖，未启动应用。",
);
