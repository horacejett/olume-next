/** 固定原消费者与真实 HTTP；仅用合成登录/批准快照代替 Electron 宿主 IO。 */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createRequire } from "node:module";
import { pinnedClient } from "../companion-cloud/pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供固定上游目录 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const h = "const h=globalThis.__olumeMarketConsumer ??= {};";
const boundaries: Record<string, string> = {
  electron: `${h} import http from 'node:http';import https from 'node:https'; export const app={isPackaged:false,getVersion:()=> '0.1.121',getPath:()=>h.root}; export const net={fetch:(...args)=>fetch(...args),request:({url,method})=>(url.startsWith('https:')?https:http).request(url,{method})};`,
  "/authManager": `${h} export const getAccessToken=()=>h.token,getActiveAuthRealm=()=> 'cn',getAuthState=()=>({isAuthenticated:true,user:{id:h.membershipId,membershipKind:'personal'}}),refresh=async()=>false,invalidateSession=async()=>{},isPassiveSharedUserDataInstance=()=>false,onAuthStateChange=()=>()=>{};`,
  "/clientEndpointsService": `${h} export const getClientEndpoint=()=>h.origin,getClientEndpointForRealm=()=>h.origin;`,
  "/logger":
    "export const createLogger=()=>({debug(){},info(){},warn(){},error(){}});",
  "/i18n": "export const getResolvedMainLocale=()=> 'zh-CN';",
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
    export {ContributionApi} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/plugin-contributions/api.ts"))};
    export * as host from ${JSON.stringify(path.join(source, "apps/desktop/src/main/plugin-contributions/host.ts"))};
    export {PluginMarketApi} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/plugin-market/api.ts"))};
    export {downloadVerifiedPlugin} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/plugin-market/download.ts"))};
    export {putLocalFile} from ${JSON.stringify(path.join(source, "apps/desktop/src/main/plugin-publisher/putObject.ts"))};
    export {ghostInstallApprovalToken,validateGhostManifest} from ${JSON.stringify(path.join(source, "apps/desktop/src/shared/ghost.ts"))};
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
    pinnedClient(source, baseline),
  ],
});
await mkdir(".codex-audit", { recursive: true });
await writeFile(
  ".codex-audit/market-contribution-consumer.mjs",
  result.outputFiles![0].text,
);
console.log(
  "已生成固定 v121 原 ContributionApi/Host、市场 API、PUT 与下载器。",
);
