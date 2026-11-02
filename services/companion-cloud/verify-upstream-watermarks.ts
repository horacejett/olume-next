/** 固定 v121 附件收集原算法与两项原断言；合成调度替代桌面生命周期。 */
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
function slice(raw: string, from: string, to: string) {
  const start = raw.indexOf(from);
  const end = raw.indexOf(to, start + from.length);
  if (start < 0 || end < start) throw Error("原附件源码边界不匹配");
  return raw.slice(start, end);
}
const raw = read("apps/desktop/src/main/maker-ipc/chatServer.ts");
const tests = read(
  "apps/desktop/src/main/maker-ipc/__tests__/chatServerParity.test.ts",
);
const lane = process.argv[2];
if (lane !== undefined && lane !== "thread") throw Error("未知附件审计分组");
const audit = path.resolve(
  ".codex-audit",
  lane === "thread" ? "thread-attachments" : "",
);
await mkdir(audit, { recursive: true });
const consumer = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
import {z} from 'zod';
${slice(raw, "const id =", "\n")}
${slice(raw, "const TURN_DOWNLOAD_CONCURRENCY =", "/** The values in order")}
export async function collect({roomId,execution,api,media,history,source,thread,plan}) {
  const s={room:{id:roomId}},run={plan},contextBefore=BigInt(execution.context_seq)+1n;
  const threadRootId=source?.threadRootId??null,laneSetup=Promise.resolve();
  let page=[...history];
${slice(raw, "        const focusMessages =", "      })();")}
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
  path.join(audit, "watermark-consumer.mjs"),
  consumer.outputFiles![0]!.text,
);
const original = await build({
  stdin: {
    loader: "ts",
    resolveDir: audit,
    contents: `
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {collect} from './watermark-consumer.mjs';
const fixture={profiles:[],urls:[],handle:vi.fn(),download:vi.fn()};
${slice(tests, "  const roomId =", "  const room =")}
let claimed=false;
const deps={dispatch:vi.fn()};
const response=route=>({body:route==='/executions/claim'?{execution:claimed?null:(claimed=true,execution)}:[]});
function arrange(){
  fixture.handle.mockImplementation(response);
  setTimeout(async()=>{
    const api=async route=>{fixture.urls.push(route);return (await fixture.handle(route,'GET')).body;};
    const {execution:run}=await api('/executions/claim');
    const history=await api('/conversations/'+roomId+'/messages?all=true&limit=100&before='+(BigInt(run.context_seq)+1n));
    deps.dispatch(await collect({roomId,execution:run,api,media:{download:fixture.download},history}));
  },1);
}
beforeEach(()=>{vi.useFakeTimers();claimed=false;fixture.urls=[];fixture.handle.mockReset();fixture.download.mockReset();deps.dispatch.mockReset();});
afterEach(()=>vi.useRealTimers());
${slice(tests, "  it('keeps legacy servers without a watermark", "\n\n});")}
`,
  },
  bundle: false,
  format: "esm",
  write: false,
});
await writeFile(
  path.join(audit, "watermark-original.test.mjs"),
  original.outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "watermark-upstream.config.mjs"),
  `export default {test:{include:[${JSON.stringify(path.relative(process.cwd(), path.join(audit, "watermark-original.test.mjs")).split(path.sep).join("/"))}]}};\n`,
);
console.log(
  "已生成固定原附件收集算法与两项原断言；调度、lane 和下载使用合成依赖。",
);
