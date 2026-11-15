/** 固定原消费者与真实 HTTP；仅用合成登录/批准快照代替 Electron 宿主 IO。 */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { pinnedClient } from "../companion-cloud/pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供固定上游目录 OLUME_CLIENT_SOURCE");
const consumers = {
  v121: { commit: "727afb1ad6902176e2ec55254154b900c489a998", appVersion: "0.1.121" },
  v136: { commit: "7227e8311a2d782f399323b21483c072fb1353b8", appVersion: "0.1.136" },
  olume41: { commit: "acb690b3bf6f835323e967a6ef9f2169be978e43", appVersion: "0.0.41" },
} as const;
const generation = process.argv[2] ?? "v121";
if (!Object.hasOwn(consumers, generation)) throw Error("消费者须为 v121、v136 或 olume41");
const { commit, appVersion } = consumers[generation as keyof typeof consumers];
const legacy = generation === "v121";
const entry = (file: string) => JSON.stringify(path.join(source, "apps/desktop/src", file));
const h = "const h=globalThis.__olumeMarketConsumer ??= {};";
const boundaries: Record<string, string> = {
  electron: `${h} import http from 'node:http';import https from 'node:https'; export const app={isPackaged:false,getVersion:()=> '${appVersion}',getPath:()=>h.root}; export const utilityProcess={fork:()=>{throw Error('测试使用快照接缝，不启动原生进程');}}; export const net={fetch:(...args)=>fetch(...args),request:({url,method})=>(url.startsWith('https:')?https:http).request(url,{method})};`,
  "/authManager": `${h} export const getAccessToken=()=>h.token,getActiveAuthRealm=()=> 'cn',getAuthState=()=>({isAuthenticated:true,user:{id:h.membershipId,membershipKind:'personal'}}),refresh=async()=>false,invalidateSession=async()=>{},isPassiveSharedUserDataInstance=()=>false,onAuthStateChange=()=>()=>{};`,
  "/clientEndpointsService": `${h} export const getClientEndpoint=()=>h.origin,getClientEndpointForRealm=()=>h.origin;`,
  "/logger":
    "export const createLogger=()=>({debug(){},info(){},warn(){},error(){}});export const getLogLevel=()=> 'info';",
  "/i18n": "export const getResolvedMainLocale=()=> 'zh-CN',createMainI18n=()=>({getResolvedMainLocale,t:(key)=>key,tCount:(key)=>key});",
  "/lifecycle": "export const onQuit=()=>{};",
  "/appSessionState": `${h} import path from 'node:path';
import { createRequire } from 'node:module';export const ownerScopedUserDataPath=(...parts)=>path.join(h.root,...parts);`,
  "/maker-host/outbound-fetch":
    "export const resolveOutboundDispatcher=async()=>undefined;",
  "/cindy-brain/index": `${h} export const getGhostManager=()=>({list:()=>[h.ghost],assertContributionReadAvailable:()=>{},approvedInstallEvidence:()=>({packageSha256:h.entry.summary.sha256})});`,
  "/plugin-contributions/prepared": `${h}
    import fs from 'node:fs/promises';import crypto from 'node:crypto';
    export const contributionOwnerKey=()=>h.membershipId,contributionAccountKey=()=>h.membershipId;
    export function assertContributionOwner(owner){if(owner!==h.membershipId)throw Error('OWNER_CHANGED');}
    export function readContributionInstallation(instanceId,expected){if(instanceId!==h.ghost.manifest.id)throw Error('NOT_FOUND');if(expected&&(expected.directory!==h.ghost.dir||expected.approvalToken!==h.entry.approvalToken))throw Error('PRECONDITION_FAILED');return {ghost:h.ghost,source:h.ghost.publishingSource};}
    export function assertPreparedInstallation(entry){assertContributionOwner(entry.owner);readContributionInstallation(entry.summary.instanceId,{directory:entry.installationDir,approvalToken:entry.approvalToken});}
    export async function assertPreparedContent(entry){assertPreparedInstallation(entry);const hash=crypto.createHash('sha256').update(await fs.readFile(entry.filePath)).digest('hex');if(hash!==entry.contentSha256)throw Error('CONTRIBUTION_PACKAGE_CHANGED');}
    export const prepareInstalledContribution=async()=>h.entry.summary,getPreparedContribution=()=>h.entry,releasePreparedContribution=async()=>{};
  `,
};
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
    ${h}
    export const configure=input=>Object.assign(h,input);
    export const installedAppVersion = ${JSON.stringify(appVersion)};
    ${legacy ? `export {ContributionApi} from ${entry("main/plugin-contributions/api.ts")};
    export * as host from ${entry("main/plugin-contributions/host.ts")};` :
    `export {GhostManager} from ${entry("main/cindy-brain/GhostManager.ts")};
    import {runGhostSnapshotWorkerRequest} from ${entry("main/cindy-brain/ghostSnapshotWorkerProcess.ts")};
    export const mutateSnapshot=async({parentDir,...request})=>runGhostSnapshotWorkerRequest(request,parentDir);`}
    export {PluginMarketApi} from ${entry("main/plugin-market/api.ts")};
    export {downloadVerifiedPlugin} from ${entry("main/plugin-market/download.ts")};
    ${legacy ? `export {putLocalFile} from ${entry("main/plugin-publisher/putObject.ts")};` : ""}
    export {ghostInstallApprovalToken,validateGhostManifest} from ${entry("shared/ghost.ts")};
  `,
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  nodePaths: [
    path.resolve("services/plugin-market/node_modules"),
    path.join(source, "apps/desktop/node_modules"),
    path.join(source, "node_modules"),
  ],
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "synthetic-host-io",
      setup(builder) {
        builder.onResolve({ filter: /^zod$/ }, () => ({
          path: createRequire(import.meta.url).resolve("zod"),
        }));
        builder.onResolve({ filter: /.*/ }, (args) => {
          const name =
            args.path === "electron"
              ? "electron"
              : path
                  .resolve(args.resolveDir, args.path)
                  .split(path.sep)
                  .join("/")
                  .replace(/\.[jt]s$/, "");
          const key = Object.keys(boundaries).find(
            (key) => name === key || name.endsWith(key),
          );
          if (key) return { path: key, namespace: "market-boundary" };
        });
        builder.onLoad(
          { filter: /.*/, namespace: "market-boundary" },
          (args) => ({
            contents: boundaries[args.path],
            loader: "ts",
            resolveDir: source,
          }),
        );
      },
    },
    pinnedClient(source, commit),
  ],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  legacy ? ".codex-audit/market-contribution-consumer.mjs" : `.codex-audit/market-consumer-${generation}.mjs`,
  result.outputFiles![0].text,
);
console.log(
  `已生成固定 ${generation} 市场消费者。`,
);
