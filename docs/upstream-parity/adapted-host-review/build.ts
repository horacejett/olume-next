import { build, type Plugin } from "esbuild";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { pinnedClient } from "../../../services/companion-cloud/pinnedClient.ts";

export const CLIENT_COMMIT = "708de4327ad1a425e5918c1cc52df8fb40d73b38";
export const CLOUD_COMMIT = "aadb8983c217b9f3194b6151efa3e4d8cd6f6d35";
const state = "const h = globalThis.__olumeAdaptedHostReview ??= {};";

export async function buildReview(output: string) {
  const client = process.env.OLUME_CLIENT_SOURCE;
  const cloud = process.env.OLUME_CLOUD_SOURCE;
  if (!client || !cloud || !path.isAbsolute(client) || !path.isAbsolute(cloud))
    throw new Error("须显式提供客户端和云源码绝对路径；不会查找真实账户配置");
  const read = (root: string, commit: string, file: string) =>
    execFileSync("git", ["show", `${commit}:${file}`], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  const clientVersion = JSON.parse(
    read(client, CLIENT_COMMIT, "apps/desktop/package.json"),
  ).version as string;
  const limits = read(
    client,
    CLIENT_COMMIT,
    "apps/desktop/src/main/cindy-brain/GhostManager.ts",
  )
    .split("\n")
    .filter((line) => /^export const MAX_(BASIC|NODE)_/.test(line))
    .join("\n");
  const signature = read(
    client,
    CLIENT_COMMIT,
    "apps/desktop/src/main/cindy-brain/ghostSignature.ts",
  )
    .split("\n")
    .filter((line) =>
      /^export const (GHOST_SIGNATURE_FILE|MAX_SIGNATURE_FILE_BYTES) =/.test(
        line,
      ),
    )
    .join("\n");
  // 只隔离 Electron 壳、登录状态容器和安装器实例；Host/API/prepared/快照/账本/上传器保持原码。
  const boundaries: Record<string, string> = {
    electron: `${state} export const app={isPackaged:true,getVersion:()=> ${JSON.stringify(clientVersion)},getPath:()=>h.temporary}; export const net={fetch:(...args)=>h.fetch(...args)};`,
    "/authManager": `${state} export const getAccessToken=()=>h.token,getActiveAuthRealm=()=> 'cn',getAuthState=()=>({isAuthenticated:true,user:{id:h.membershipId,membershipKind:'personal'}}),refresh=()=>h.refresh(),invalidateSession=async()=>{},isPassiveSharedUserDataInstance=()=>false,onAuthStateChange=()=>()=>{};`,
    "/clientEndpointsService": `${state} export const getClientEndpoint=()=>h.origin,getClientEndpointForRealm=()=>h.origin;`,
    "/appSessionState": `${state} import path from 'node:path'; export const ownerScopedUserDataPath=(...parts)=>path.join(h.clientData,...parts),activeOwnerScopeKey=()=>h.ownerEpoch,getActiveAppSession=()=>({mode:'cloud',dataOwnerId:h.membershipId}),isAppSessionBoundaryPending=()=>false;`,
    "/logger":
      "export const createLogger=()=>({debug(){},info(){},warn(){},error(){}});",
    "/i18n": "export const getResolvedMainLocale=()=> 'zh-CN';",
    "/lifecycle": "export const onQuit=()=>{};",
    "/maker-host/outbound-fetch": `${state} export const resolveOutboundDispatcher=async()=>h.dispatcher;`,
    "/cindy-brain/index": `${state} export const getGhostManager=()=>h.manager;`,
    "/cindy-brain/GhostManager": `import {PLUGIN_MEMBER_UPLOAD_MAX_ARCHIVE_BYTES,PLUGIN_MEMBER_UPLOAD_MAX_UNCOMPRESSED_BYTES,PLUGIN_MEMBER_UPLOAD_MAX_ZIP_ENTRIES} from '@cindy/plugin-protocol';\n${limits}`,
    "/cindy-brain/ghostSignature": signature,
  };
  const boundariesPlugin: Plugin = {
    name: "isolated-electron-boundary",
    setup(builder) {
      // 多次载入 Host 用于模拟内存重建；Undici 私有 handler 标记必须共享同一个安装实例。
      builder.onResolve({ filter: /^undici$/ }, () => ({
        path: createRequire(
          path.join(client, "apps/desktop/package.json"),
        ).resolve("undici"),
        external: true,
      }));
      builder.onResolve({ filter: /^zod$/ }, () => ({
        path: createRequire(
          path.join(client, "apps/desktop/package.json"),
        ).resolve("zod"),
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
        if (key) return { path: key, namespace: "review-boundary" };
      });
      builder.onLoad(
        { filter: /.*/, namespace: "review-boundary" },
        (args) => ({
          contents: boundaries[args.path],
          loader: "ts",
          resolveDir: client,
        }),
      );
    },
  };
  await mkdir(output, { recursive: true });
  const common = {
    bundle: true,
    format: "esm" as const,
    platform: "node" as const,
    target: "node22",
    metafile: true as const,
    logLevel: "silent" as const,
    nodePaths: [
      path.join(client, "apps/desktop/node_modules"),
      path.join(client, "node_modules"),
      path.join(cloud, "node_modules"),
    ],
    banner: {
      js: 'import {createRequire} from "node:module";const require=createRequire(import.meta.url);',
    },
  };
  const result = await build({
    ...common,
    stdin: {
      loader: "ts",
      resolveDir: client,
      contents: `
    ${state}
    import {Agent,fetch} from 'undici';
    export const configure=input=>Object.assign(h,input);
    export function network(ca){ const dispatcher=new Agent({connect:{ca}}); return {dispatcher,fetch:(input,init)=>fetch(input,{...init,dispatcher}),close:()=>dispatcher.close()}; }
    export {ContributionApi} from ${JSON.stringify(path.join(client, "apps/desktop/src/main/plugin-contributions/api.ts"))};
    export * as host from ${JSON.stringify(path.join(client, "apps/desktop/src/main/plugin-contributions/host.ts"))};
  `,
    },
    outfile: path.join(output, "consumer.mjs"),
    plugins: [boundariesPlugin, pinnedClient(client, CLIENT_COMMIT)],
  });
  const server = await build({
    ...common,
    stdin: {
      loader: "ts",
      resolveDir: cloud,
      contents: `
    export {createCloudRuntime} from ${JSON.stringify(path.join(cloud, "services/runtime.ts"))};
    export {readConfig} from ${JSON.stringify(path.join(cloud, "apps/account-service/src/config.ts"))};
    export {runBootstrapOperation} from ${JSON.stringify(path.join(cloud, "apps/account-service/src/account-bootstrap.ts"))};
    export {createNewApiAdapter} from ${JSON.stringify(path.join(cloud, "apps/account-service/src/new-api.ts"))};
    export {inspectPackage} from ${JSON.stringify(path.join(cloud, "services/plugin-market/package.ts"))};
  `,
    },
    outfile: path.join(output, "cloud.mjs"),
    external: ["bufferutil", "utf-8-validate"],
    plugins: [pinnedClient(cloud, CLOUD_COMMIT)],
  });
  const keyFiles = [
    "apps/desktop/src/main/plugin-contributions/host.ts",
    "apps/desktop/src/main/plugin-contributions/api.ts",
    "apps/desktop/src/main/plugin-contributions/prepared.ts",
    "apps/desktop/src/main/cindy-brain/exportGhostPackage.ts",
    "apps/desktop/src/main/serverApiClient.ts",
    "apps/desktop/src/main/plugin-publisher/putObject.ts",
  ];
  const clientRequire = createRequire(
    path.join(client, "apps/desktop/package.json"),
  );
  const dependencies = Object.fromEntries(
    ["undici", "zod", "jszip"].map((name) => [
      name,
      clientRequire(name + "/package.json").version as string,
    ]),
  );
  const manifest = {
    clientCommit: CLIENT_COMMIT,
    cloudCommit: CLOUD_COMMIT,
    clientVersion,
    dependencies,
    boundaries: Object.keys(boundaries),
    files: keyFiles.map((file) => ({
      path: file,
      sha256: createHash("sha256")
        .update(read(client, CLIENT_COMMIT, file))
        .digest("hex"),
    })),
    consumerInputs: Object.keys(result.metafile.inputs),
    cloudInputs: Object.keys(server.metafile.inputs),
  };
  await writeFile(
    path.join(output, "build-manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
}
