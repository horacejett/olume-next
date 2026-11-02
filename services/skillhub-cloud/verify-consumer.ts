/** 固定 v121 原发布/安装消费者；仅替换 Electron/登录/全局链接等外部环境。 */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { pinnedClient } from "../companion-cloud/pinnedClient.ts";

const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供固定上游目录 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const h = "const h=globalThis.__olumeSkillHubConsumer ??= {};";
const boundaries: Record<string, string> = {
  electron: `${h} import http from 'node:http';import https from 'node:https';import path from 'node:path';
    export const app={isPackaged:false,isReady:()=>true,getVersion:()=> '0.1.121',getPath:name=>path.join(h.root??path.resolve('.codex-audit/skillhub-unconfigured'),name),getAppPath:()=>h.root,on(){},once(){}};
    export const net={fetch:(...args)=>fetch(...args),request:({url,method})=>(url.startsWith('https:')?https:http).request(url,{method})};
    export const shell={trashItem:async()=>{throw Error('合成环境不允许系统回收站操作')}};`,
  "/authManager": `${h} export const getAccessToken=()=>h.token,getActiveAuthRealm=()=> 'cn',getCurrentDataOwnerId=()=>h.accountId,getCurrentUserId=()=>h.membershipId,
    getAuthState=()=>({isAuthenticated:true,user:{id:h.membershipId,membershipKind:'personal',orgSlug:null}}),refresh=async()=>false,invalidateSession=async()=>{},isPassiveSharedUserDataInstance=()=>false,onAuthStateChange=()=>()=>{};`,
  "/clientEndpointsService": `${h} export const getClientEndpoint=name=>name==='cindySkillHubApiBaseUrl'?h.origin:'',getClientEndpointForRealm=name=>name==='cindySkillHubApiBaseUrl'?h.origin:'';`,
  "/logger":
    "export const createLogger=()=>({debug(){},info(){},warn(){},error(){}}),maskPath=()=>'[合成路径]';",
  "/i18n": "export const getResolvedMainLocale=()=> 'zh-CN';",
  "/appSessionState": `${h} import path from 'node:path';export const ownerScopedUserDataPath=(...parts)=>path.join(h.root,'userData',...parts),activeOwnerScopeKey=()=>h.accountId,isAppSessionBoundaryPending=()=>false;`,
  "/appCapabilities":
    "export const getAppCapabilities=()=>({canUseSkillHubCloud:true});",
  "/authBoundaryQuarantine":
    "export const assertGhostSkillProjectionBoundaryStableForOwner=()=>{},withSharedGlobalSkillProjectionMutation=async(_owner,run)=>run();",
  "/maker-host/shared-global-skills":
    "export const projectWorkingDirFromSkillPath=()=>null,prepareSharedProjectSkillLinks=async()=>({ok:true}),prepareSharedGlobalSkillLinks=async()=>({ok:true});",
  "/maker-host/built-in-skills":
    "export const BUILT_IN_LEARN_SKILL_NAME='skill-creator',builtInSkillDescriptors=()=>[],canonicalBuiltInSkillActivationPath=p=>p;",
  "/maker-host/built-in-skill-activation": `${h} import path from 'node:path';export const builtInSkillsRoot=()=>path.join(h.root,'built-ins'),sharedBuiltInSkillsRoot=()=>path.join(h.root,'shared-built-ins');`,
  "/maker-host/outbound-fetch":
    "export const resolveOutboundDispatcher=async()=>undefined;",
  "/lifecycle": "export const onQuit=()=>{};",
};
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `${h}
    export const configure=input=>Object.assign(h,input);
    export {SkillPublishService} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/skillhub/publishService.ts"))};
    export {SkillhubMarketService} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/skillhub/marketService.ts"))};
    export * as installer from ${JSON.stringify(path.join(source, "apps/desktop/src/main/skillhub/installService.ts"))};
    export {registryService} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/skillhub/registry/index.ts"))};
    export {download} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/downloader/index.ts"))};
    export {computeFolderHash} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/skillhub/folderHash.ts"))};`,
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  metafile: true,
  nodePaths: [
    path.resolve("services/skillhub-cloud/node_modules"),
    path.join(source, "apps/desktop/node_modules"),
    path.join(source, "node_modules"),
  ],
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "skillhub-synthetic-environment",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          const name =
            args.path === "electron"
              ? "electron"
              : path
                  .resolve(args.resolveDir, args.path)
                  .split(path.sep)
                  .join("/")
                  .replace(/\.[jt]s$/, "");
          const boundary = Object.keys(boundaries).find(
            (key) => name === key || name.endsWith(key),
          );
          if (boundary)
            return { path: boundary, namespace: "skillhub-boundary" };
        });
        builder.onLoad(
          { filter: /.*/, namespace: "skillhub-boundary" },
          (args) => ({
            contents: boundaries[args.path],
            loader: "ts",
            resolveDir: source,
          }),
        );
      },
    },
    pinnedClient(source, baseline),
  ],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  ".codex-audit/skillhub-consumer.mjs",
  result.outputFiles![0].text,
);
const files = Object.keys(result.metafile!.inputs)
  .filter((file) => file.startsWith("pinned:"))
  .map((file) => file.slice("pinned:".length))
  .map((file) => {
    const relative = path.relative(source, file).split(path.sep).join("/");
    const bytes = execFileSync("git", ["show", `${baseline}:${relative}`], {
      cwd: source,
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      file: relative,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  });
await writeFile(
  ".codex-audit/skillhub-consumer-source.json",
  JSON.stringify(
    { commit: baseline, files, boundaries: Object.keys(boundaries) },
    null,
    2,
  ) + "\n",
);
console.log("已构建固定 v121 原发布器、市场服务、安装器与共享下载器。");
