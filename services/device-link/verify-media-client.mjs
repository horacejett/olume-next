/** 固定上游桌面传输函数 + 本地真实账户 HTTP；不启动 Electron，不使用真实账户。 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const sourceRoot = process.env.OLUME_UPSTREAM_GIT ?? root;
const { commit } = JSON.parse(
  await readFile(
    path.join(root, "packages/device-link-relay/UPSTREAM.json"),
    "utf8",
  ),
);
const upstream = (file) =>
  execFileSync("git", ["-C", sourceRoot, "show", `${commit}:${file}`], {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
const directory = await mkdtemp(path.join(tmpdir(), "olume-media-client-"));
let service;
let server;
try {
  const serviceFile = path.join(directory, "service.cjs");
  await build({
    entryPoints: [path.join(root, "services/device-link/index.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: serviceFile,
  });
  const { createDeviceLinkService } = createRequire(import.meta.url)(
    serviceFile,
  );
  server = createServer((request, response) => {
    if (request.url?.startsWith("/api/device-link/relay/blob/"))
      assert.equal(request.headers.authorization, undefined);
    void service.handleHttp(request, response).then((handled) => {
      if (!handled) {
        response.writeHead(404);
        response.end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const token = "synthetic-media-smoke-token";
  service = createDeviceLinkService({
    dataDirectory: path.join(directory, "data"),
    region: "global",
    isSessionActive: (identity) =>
      identity.ownerId === "synthetic" &&
      identity.region === "global" &&
      identity.deviceId === "desktop" &&
      identity.sessionId === "session",
    media: { publicBaseUrl: origin, allowLoopback: true },
    authenticate: async (value) => {
      assert.equal(value, token);
      return {
        ownerId: "synthetic",
        region: "global",
        deviceId: "desktop",
        sessionId: "session",
        expiresAt: Date.now() + 60_000,
      };
    },
  });
  const clientFile = path.join(directory, "client.mjs");
  const shims = {
    electron: "export const net = { fetch: (...args) => fetch(...args) };",
    "../appCapabilities.js": "export const requireAppCapability = () => {};",
    "./sharedTaskMediaContext.js":
      "export const sharedTaskMediaId = () => undefined;",
    "../logger.js":
      "export const createLogger = () => ({ debug() {}, warn() {} });",
    // 此 smoke 验证正常读盘/网络合同；原 IPC 权限错误映射由客户端自身测试负责。
    "./sourceFileError":
      "export const sourceFileReadError = error => error; export const withSourceFileHandleContext = (_, read) => read();",
    "./deviceLinkApi.js": `export async function deviceLinkApiFetch(route, options) {
      const response = await fetch(${JSON.stringify(origin)} + route, { method: options.method,
        headers: { Authorization: ${JSON.stringify("Bearer " + token)}, "Content-Type": "application/json" }, body: JSON.stringify(options.body) });
      if (!response.ok) throw new Error("API " + response.status);
      return response.json();
    }`,
  };
  const originals = {
    "./mediaMime": "apps/desktop/src/main/device-link/mediaMime.ts",
    "../utils/errorChain.js": "apps/desktop/src/main/utils/errorChain.ts",
  };
  await build({
    stdin: {
      contents: upstream("apps/desktop/src/main/device-link/mediaTransfer.ts"),
      loader: "ts",
      sourcefile: "upstream/mediaTransfer.ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: clientFile,
    plugins: [
      {
        name: "合成宿主边界",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, (args) =>
            args.path in shims || args.path in originals
              ? { path: args.path, namespace: "fixture" }
              : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents: shims[args.path] ?? upstream(originals[args.path]),
            loader: "ts",
          }));
        },
      },
    ],
  });
  const client = await import(pathToFileURL(clientFile).href);
  const bytes = Buffer.from("hello upstream media");
  const uploaded = await client.uploadBuffer(bytes, { ext: "txt" });
  assert.equal(uploaded.size, bytes.length);
  assert.deepEqual((await client.downloadToBuffer(uploaded.key)).bytes, bytes);
  const range = await client.openMediaStream(uploaded.key, "bytes=6-13");
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "upstream");
  const destination = path.join(directory, "download.txt");
  await client.downloadToFile(uploaded.key, destination, {
    size: uploaded.size,
    sha256: uploaded.sha256,
  });
  assert.deepEqual(await readFile(destination), bytes);
  await assert.rejects(
    client.downloadToFile(uploaded.key, path.join(directory, "invalid.txt"), {
      size: bytes.length,
      sha256: "0".repeat(64),
    }),
    /完整性/,
  );
  const fileUpload = await client.uploadLocalFile(destination);
  assert.equal(fileUpload.sha256, uploaded.sha256);
  // 真正跨过原 64 MiB 分界，不改常量来假装覆盖流式路径。
  const largeFile = path.join(directory, "large.bin");
  await writeFile(largeFile, Buffer.alloc(65 * 1024 * 1024, 7));
  const large = await client.uploadLocalFile(largeFile);
  assert.equal(large.size, 65 * 1024 * 1024);
  const tail = await client.openMediaStream(large.key, "bytes=-4");
  assert.deepEqual(Buffer.from(await tail.arrayBuffer()), Buffer.alloc(4, 7));
  for (const key of [uploaded.key, fileUpload.key, large.key])
    await client.removeRemote(key);
  await assert.rejects(client.downloadToBuffer(uploaded.key), /API 404/);
  console.info(
    JSON.stringify({
      result: "通过",
      upstream: commit,
      scenarios: [
        "原 uploadBuffer",
        "原 uploadLocalFile 小文件与65MiB流式",
        "原 downloadToBuffer",
        "原 openMediaStream Range",
        "原 downloadToFile 完整性",
        "原 removeRemote",
      ],
      nativeRuntime: "未运行 Electron；net.fetch 用 Node fetch 合成边界",
    }),
  );
} finally {
  await service?.close();
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await rm(directory, { recursive: true, force: true });
}
