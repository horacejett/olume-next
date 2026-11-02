/** 固定 v121 托管语音 完整 main 测试；只替换 Electron/登录外部边界，不改业务与断言。 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire, isBuiltin } from "node:module";
const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source))
  throw Error("请提供上游绝对路径 OLUME_CLIENT_SOURCE");
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const root = path.resolve(".codex-audit/speech-upstream");
const normalizedRoot = root.split(path.sep).join("/");
const loaded = new Set();
const files = new Set(
  execFileSync("git", ["ls-tree", "-r", "--name-only", baseline], {
    cwd: source,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .trim()
    .split("\n"),
);
function read(file) {
  return execFileSync("git", ["show", `${baseline}:${file}`], {
    cwd: source,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}
function materialize(file) {
  const output = path.join(root, file);
  if (!loaded.has(file)) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, read(file));
    loaded.add(file);
  }
  return output;
}
function resolve(file) {
  return [
    file,
    file.replace(/\.js$/, ".ts"),
    file + ".ts",
    file + ".tsx",
    file + "/index.ts",
    file + ".json",
  ].find((candidate) => files.has(candidate));
}
function packageEntry(id) {
  const [name, ...sub] = id.slice(7).split("/");
  const manifest = `packages/${name}/package.json`;
  if (!files.has(manifest)) return;
  const pkg = JSON.parse(read(manifest));
  const value =
    pkg.exports?.[sub.length ? "./" + sub.join("/") : "."] ?? pkg.main;
  const target =
    typeof value === "string"
      ? value
      : (value?.import ?? value?.default ?? value?.types);
  return target ? path.posix.join("packages", name, target) : undefined;
}
const electron = materialize("apps/desktop/src/test/vitest/electron-stub.ts");
// 原 Electron 测试边界，仅将全局固定临时目录改为本轮 PID 隔离，避免触碰其他演练。
fs.writeFileSync(
  electron,
  read("apps/desktop/src/test/vitest/electron-stub.ts").replace(
    "'xdt-maker-vitest-electron'",
    "'olume-speech-vitest-' + process.pid",
  ),
);
const mobileAliases = Object.fromEntries(
  ["expo-application", "expo-constants", "expo-localization"].map((id) => [
    id,
    materialize(`apps/mobile/src/__tests__/${id}.mock.ts`),
  ]),
);
const auth = path.resolve(".codex-audit/speech-auth.mjs");
fs.writeFileSync(
  auth,
  `
export const getAuthState=()=>({status:'signed-out',user:null});
export const getCurrentDataOwnerId=()=> 'synthetic-speech';
export const getCurrentUserId=()=> null;
export const getAccessToken=async()=> {throw Error('测试未授权真实网络');};
export const forceRefreshAccessToken=getAccessToken;
export const refreshAccessToken=getAccessToken;
`,
);
// 保持原目录，使测试中的 import.meta.url 夹具读取仍指向固定 Git 内容。
for (const file of files) {
  if (
    file.startsWith("apps/desktop/src/main/voice-input/") ||
    file.startsWith("packages/voice-input-core/") ||
    file.startsWith("apps/mobile/src/__tests__/mobile") ||
    file.startsWith("apps/mobile/src/session/mobile")
  )
    materialize(file);
}
export default {
  root,
  cacheDir: path.resolve(".codex-audit/speech-vitest-cache"),
  define: { __DEV__: false },
  plugins: [
    {
      name: "fixed-git-source",
      enforce: "pre",
      transform(code) {
        return code.startsWith("#!")
          ? { code: code.replace(/^#![^\n]*(?:\n|$)/, ""), map: null }
          : null;
      },
      resolveId(id, importer) {
        if (mobileAliases[id]) return mobileAliases[id];
        if (id === "electron") return electron;
        if (id === "original-fs") return "node:fs";
        if (id.endsWith("?raw") && importer && id.startsWith(".")) {
          const file = path
            .relative(
              root,
              path.resolve(path.dirname(importer), id.slice(0, -4)),
            )
            .split(path.sep)
            .join("/");
          if (files.has(file)) return materialize(file) + "?raw";
        }
        let file;
        const fromMirror = importer
          ?.split(path.sep)
          .join("/")
          .startsWith(normalizedRoot + "/");
        if (
          path.isAbsolute(id) &&
          id
            .split(path.sep)
            .join("/")
            .startsWith(normalizedRoot + "/")
        )
          file = path.relative(root, id).split(path.sep).join("/");
        else if (id.startsWith(".") && fromMirror)
          file = path
            .relative(root, path.resolve(path.dirname(importer), id))
            .split(path.sep)
            .join("/");
        else if (id.startsWith("@/"))
          file =
            (importer?.includes("/apps/mobile/")
              ? "apps/mobile/src/"
              : "apps/desktop/src/renderer/") + id.slice(2);
        else if (id.startsWith("@cindy/")) file = packageEntry(id);
        if (file) {
          const candidate = resolve(file);
          if (candidate === "apps/desktop/src/main/authManager.ts") return auth;
          if (candidate) return materialize(candidate);
        }
        if (
          !id.startsWith(".") &&
          !path.isAbsolute(id) &&
          !isBuiltin(id) &&
          id !== "vitest" &&
          !id.startsWith("@cindy/") &&
          fromMirror
        ) {
          try {
            return createRequire(
              path.join(source, path.relative(root, importer)),
            ).resolve(id);
          } catch {}
        }
      },
    },
  ],
  test: {
    include: [
      "apps/desktop/src/main/voice-input/__tests__/{CindyVoiceSessionClient,RealtimeAsrWebSocketProvider,VolcengineSaucAsrProvider,FallbackAsrProvider,LiteLlmTextModelClient,voiceInputStartError,refinerErrorKind,VoiceInputRefinerRouting,VoiceInputModelSelection,voiceInputCustomAsrPersistence,VoiceInputDataStore,VoiceInputSessionRecorder}.test.ts",
      "apps/mobile/src/__tests__/{mobileCindyVoiceSession,mobileRealtimeAsrProvider,mobileVolcengineStopFinalization,mobileVoiceRateLimit,mobileVoiceInput,mobileVoiceController,mobileVoiceStartup,mobileVoiceCredentialStore,mobileVoiceDiagnostics,mobileVoiceHistoryStore}.test.ts",
      "packages/voice-input-core/src/__tests__/{VoiceInputController,BufferedAsrProvider,DictationRefiner,DictationExternalEditInspector,pauseRefinement,refinementContext,pcmActivity,VoiceConversationInput}.test.ts",
    ],
    env: {
      EXPO_PUBLIC_XDT_DEVICE_LINK_API_BASE_URL: "https://relay.example.invalid",
      EXPO_PUBLIC_XDT_MOBILE_VOICE_LITELLM_BASE_URL:
        "https://gateway.example.invalid",
      EXPO_PUBLIC_ENDPOINT_MANIFEST_BASE_URL:
        "https://manifest.cn.example.invalid/app",
      EXPO_PUBLIC_ENDPOINT_MANIFEST_PEER_BASE_URL:
        "https://manifest.global.example.invalid/app",
    },
    environment: "node",
    globals: true,
  },
};
