/** 固定原头像校验/公开上传/完整manage入口，图像解码边界由测试宿主提供。 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { build, type Plugin } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const sharpEntry = createRequire(path.join(source, "package.json")).resolve(
  "sharp",
);
const nativeSharp: Plugin = {
  name: "upstream-native-sharp",
  setup(build) {
    build.onResolve({ filter: /^sharp$/ }, () => ({
      path: sharpEntry,
      external: true,
    }));
  },
};
const plugins = [nativeSharp, pinnedClient(source, baseline)];
const fixtureRoot = path.resolve(".codex-audit/member-profile-upstream");
const testDirectory = path.join(fixtureRoot, "apps/desktop/src/main/__tests__");
for (const file of [
  "apps/desktop/resources/bgicon.jpg",
  "apps/desktop/resources/icon.png",
  "apps/desktop/src/main/__tests__/fixtures/hdr-avatar/pq-bt2100.png",
]) {
  const destination = path.join(fixtureRoot, file);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(
    destination,
    execFileSync("git", ["show", `${baseline}:${file}`], { cwd: source }),
  );
}
await mkdir(".codex-audit", { recursive: true });
for (const name of ["profileEdit", "ossPublicUpload"]) {
  const output = await build({
    entryPoints: [
      path.join(source, `apps/desktop/src/main/__tests__/${name}.test.ts`),
    ],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    external: ["vitest"],
    define: { __dirname: JSON.stringify(testDirectory) },
    plugins,
  });
  await writeFile(
    `.codex-audit/member-profile-${name}.test.mjs`,
    output.outputFiles![0]!.text,
  );
}
await writeFile(
  ".codex-audit/member-profile-upstream.config.mjs",
  "export default {test:{include:['.codex-audit/member-profile-*.test.mjs']}};\n",
);
const raw = execFileSync(
  "git",
  ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
  { cwd: source, encoding: "utf8" },
);
const start = raw.indexOf("    manage: input =>"),
  end = raw.indexOf("    status: async", start);
if (start < 0 || end < start) throw Error("原manage边界不匹配");
const output = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerClient.ts"))};
export * from ${JSON.stringify(path.join(source, "apps/mobile/src/chat/chatServerSubscription.ts"))};
import {validateAvatarUpload} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/profileEdit.ts"))};
import {uploadPublicAsset as uploadOriginal} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/ossPublicUpload.ts"))};
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
export function desktopMemberProfile(deps){
 const {api,selfId,net,nativeImage,getClientEndpoint,getAccessToken,current}=deps;
 const supportsMemberAvatar=deps.supported!==false,id=z.string().uuid(),changed=()=>{};
 const result=async run=>{try{return {ok:true,...await run()};}catch(error){return {ok:false,errorCode:error.message};}};
 const resolveGroup=async room=>id.parse(room),groupSnapshot=room=>api('/conversations/'+room+'/snapshot');
 const uploadPublicAsset=deps.upload??uploadOriginal;
 return {${raw.slice(start, end)}};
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
  ".codex-audit/member-profile-consumer.mjs",
  output.outputFiles![0]!.text,
);
console.log("已生成完整原头像校验/上传测试、原manage与完整手机消费者。");
