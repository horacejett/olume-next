/** 固定原消费者业务代码，只有登录、原生环境与本地持久化为合成边界。 */
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { pinnedClient } from "../companion-cloud/pinnedClient.ts";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供 OLUME_CLIENT_SOURCE 绝对路径");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const h = "const h=globalThis.__olumeSpeechConsumer ??= {};";
const boundaries: Record<string, string> = {
  electron: `${h} export const app={getVersion:()=> '0.1.121',getPath:()=>{throw Error('禁止消费者写真实目录')}}; export const net={fetch:(...args)=>fetch(...args)};`,
  "expo-constants": "export default {nativeAppVersion:'0.1.121'};",
  "/authManager": `${h} export const getAccessToken=()=>h.token,refresh=async()=>false,invalidateSession=async()=>{};`,
  "/clientEndpointsService": `${h} export const getClientEndpoint=()=>h.origin;`,
  "/appCapabilities":
    "export const getAppCapabilities=()=>({canUseCindyAccountServices:true}),requireAppCapability=()=>{};",
  "/logger":
    "export const createLogger=()=>({debug(){},info(){},warn(){},error(){}});",
  "/i18n":
    "export const getResolvedMainLocale=()=> 'zh-CN'; export const i18n={language:'zh-CN',t:key=>key};",
  "/maker-host/outbound-fetch":
    "export const outboundFetch=(...args)=>fetch(...args),createOutboundHttpAgent=async()=>undefined,resolveOutboundDispatcher=async()=>undefined;",
  "/model-access/gatewayKeyRejection":
    "export const reportCindyGatewayKeyRejected=()=>{throw Error('托管路径不应访问 BYOK 凭据')};",
  "/voice-input/VoiceInputSessionRecorder":
    "export const isVoiceInputRecordingEnabled=()=>false,makeRecorderSessionId=()=> 'synthetic';export class VoiceInputSessionRecorder {}",
  "/config/env": `${h} export let VOICE_API_BASE_URL=''; h.updateOrigin=()=>{VOICE_API_BASE_URL=h.origin};export const AUTH_REGION='cn',DEVICE_LINK_API_BASE_URL='';`,
  "/auth/secureStorage":
    "export const getSecureItem=async()=>null,deleteSecureItem=async()=>{};",
  "/session/mobileVoiceHistoryStore":
    "export const listMobileVoiceHistoryHosts=async()=>[];",
  "/debug/mobileDebugLog": "export const mobileDebugLog=()=>{};",
  "/device-link/selfHostedRelayRouting":
    "export const selfHostedRelayAuthorizationFor=()=>null;",
};
const entry = (file: string) => JSON.stringify(path.join(source, file));
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `${h}
export const configure=input=>{Object.assign(h,input);h.updateOrigin?.()};
export {CindyVoiceRunContext} from ${entry("apps/desktop/src/main/voice-input/CindyVoiceSessionClient.ts")};
export {RealtimeAsrWebSocketProvider} from ${entry("apps/desktop/src/main/voice-input/RealtimeAsrWebSocketProvider.ts")};
export {VolcengineSaucAsrProvider} from ${entry("apps/desktop/src/main/voice-input/VolcengineSaucAsrProvider.ts")};
export {LiteLlmTextModelClient,getLiteLlmRefinerHttpDispatcher} from ${entry("apps/desktop/src/main/voice-input/LiteLlmTextModelClient.ts")};
export {MobileCindyVoiceRunContext,createMobileCindyVoiceCredential} from ${entry("apps/mobile/src/session/mobileCindyVoiceSession.ts")};
export {apiFetchRaw} from ${entry("apps/mobile/src/api/client.ts")};`,
  },
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  metafile: true,
  nodePaths: [
    path.join(source, "apps/desktop/node_modules"),
    path.join(source, "apps/mobile/node_modules"),
    path.join(source, "node_modules"),
  ],
  banner: {
    js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);",
  },
  plugins: [
    {
      name: "speech-synthetic-environment",
      setup(builder) {
        builder.onResolve({ filter: /.*/ }, (args) => {
          const name = ["electron", "expo-constants"].includes(args.path)
            ? args.path
            : path
                .resolve(args.resolveDir, args.path)
                .split(path.sep)
                .join("/")
                .replace(/\.[jt]s$/, "");
          const boundary = Object.keys(boundaries).find(
            (key) =>
              name === key ||
              name.endsWith(key) ||
              (args.path.startsWith("@/") && "/" + args.path.slice(2) === key),
          );
          if (boundary) return { path: boundary, namespace: "speech-boundary" };
        });
        builder.onLoad(
          { filter: /.*/, namespace: "speech-boundary" },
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
  ".codex-audit/speech-consumer.mjs",
  result.outputFiles![0].text,
);
const files = Object.keys(result.metafile!.inputs)
  .filter((file) => file.startsWith("pinned:"))
  .map((file) => {
    const relative = path
      .relative(source, file.slice(7))
      .split(path.sep)
      .join("/");
    return {
      file: relative,
      sha256: createHash("sha256")
        .update(
          execFileSync("git", ["show", `${baseline}:${relative}`], {
            cwd: source,
            maxBuffer: 16 * 1024 * 1024,
          }),
        )
        .digest("hex"),
    };
  });
await writeFile(
  ".codex-audit/speech-consumer-source.json",
  JSON.stringify(
    { commit: baseline, files, boundaries: Object.keys(boundaries) },
    null,
    2,
  ) + "\n",
);
console.log(
  `已构建 ${files.length} 个固定原消费者模块，仅用于合成 HTTP/WS 互操作。`,
);
