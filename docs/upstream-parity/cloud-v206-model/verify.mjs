// 本地导出两个桌面提交和旧网关实现，无需已安装应用、登录信息或线上连接。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { buildSync } from "esbuild";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import rosters from "./rosters.json" with { type: "json" };
import { createPublicModelCatalog } from "../../../services/model-catalog/index.ts";
import { createModelGatewayServer } from "../../../services/model-gateway.ts";
import { createNewApiAdapter } from "../../../apps/account-service/src/new-api.ts";

const cloud = fileURLToPath(new URL("../../../", import.meta.url));
assert(process.argv[2], "请提供含指定 Git 对象和已有依赖的桌面仓路径");
const desktop = resolve(process.argv[2]);
const clients = [
  ["0.159.2", "756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b"],
  ...(process.argv.includes("--integrated")
    ? [
        ["0.180.0", "92758c795e0db252f4b9ddbae94e6af3581a365d"],
        ["0.180.0", "378ab54673f573e26bcc5df30349efd6f45787bc"],
      ]
    : [["0.180.0", "38137551369cc49fe04d36310b57d34444844b10"]]),
];
const previous = "c15965f7779850361578b75bda9d4f40fca56092";
const baseline = "d900407761a9c9db81c808b12d5005503c9f44e4";
const deployedWorker = "305d39f8192a5a8dcd15d2af0d01c1bbe6d3313c";
const name = "gpt-6.3-astra";
const control = "gpt-5.6-sol";
const scratch = join(cloud, ".codex-audit");
mkdirSync(scratch, { recursive: true });
const work = mkdtempSync(join(scratch, "model-compat-"));
const env = {
  PATH: process.env.PATH,
  HOME: work,
  TMPDIR: work,
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
};
const servers = [];
const localImport = (file) => import(pathToFileURL(file).href);
function archive(repo, rev, files) {
  const dir = join(work, rev);
  mkdirSync(dir);
  const file = dir + ".tar";
  execFileSync("git", ["-C", repo, "archive", "--format=tar", "--output=" + file, rev, ...files], { env });
  execFileSync("tar", ["-xf", file], { cwd: dir, env });
  const link = join(dir, "node_modules/@cindy");
  mkdirSync(link, { recursive: true });
  for (const name of ["model-providers", "model-compat", "maker-shared"]) {
    if (files.includes("packages/" + name))
      symlinkSync(join(dir, "packages", name), join(link, name), "junction");
  }
  return dir;
}

async function client(version, rev) {
  const root = archive(desktop, rev, [
    "apps/desktop/package.json",
    "scripts/ensure-agent-binaries.mjs",
    "packages/model-providers",
    "packages/model-compat",
    "packages/maker-shared",
    "apps/desktop/src/main/maker-host",
    "apps/desktop/src/main/agent-binaries/binary-version-probe.ts",
    "apps/desktop/src/main/model-access/modelsSyncRefresh.ts",
    "apps/desktop/src/shared",
    "packages/maker-core/src/agents/codex/app-server/list-models.ts",
    "tools/codex-package/latest.json",
    "config/endpoint.json",
  ]);
  const read = (file) => readFileSync(join(root, file), "utf8");
  assert.equal(JSON.parse(read("apps/desktop/package.json")).version, "0.0.65");
  assert.match(read("scripts/ensure-agent-binaries.mjs"), /pinDir: ['"]codex-package['"]/);
  const pin = JSON.parse(read("tools/codex-package/latest.json"));
  assert.equal(pin.version, version);
  assert.equal(
    pin.runtimeAssets["darwin-arm64"].url,
    "https://github.com/openai/codex/releases/download/rust-v" +
      version +
      "/codex-package-aarch64-apple-darwin.tar.gz",
  );
  const endpoint = JSON.parse(read("config/endpoint.json"));
  assert.equal(endpoint.modelCatalogApiBaseUrl, "https://c.olume.cn");
  assert.equal(endpoint.modelAccessApiBaseUrl, endpoint.modelCatalogApiBaseUrl);
  symlinkSync(join(desktop, "node_modules/semver"), join(root, "node_modules/semver"), "junction");
  const entry = join(root, "desktop.mjs");
  copyFileSync(new URL("./desktop.mjs", import.meta.url), entry);
  // 跟随 providerRoute 和 codexModelDiscovery 原测，隔离 Electron 及登录状态，纯映射不访问磁盘账号。
  const stub = join(root, "isolated.mjs");
  writeFileSync(
    stub,
    'export const app={getPath(){throw Error("不读取桌面数据")}}, getAppCapabilities=()=>({canUseCindyGateway:true}), isNativeProviderAuthBound=()=>false',
  );
  for (const file of ["appCapabilities", "maker-host/nativeProviderAuthBinding"])
    copyFileSync(stub, join(root, "apps/desktop/src/main", file + ".js"));
  const outfile = join(root, "consumer.mjs");
  buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node22",
    outfile,
    define: { "import.meta.env": '{"VITE_CINDY_AUTH_REGION":"cn"}' },
    alias: { electron: stub },
    nodePaths: [join(desktop, "node_modules")],
  });
  return localImport(outfile);
}

async function historical(ref) {
  const root = archive(cloud, ref, [
    "package.json",
    "services/model-gateway.ts",
    "services/model-catalog",
    "apps/account-service/src",
    "packages/model-providers",
    "packages/model-compat",
  ]);
  return {
    createNewApiAdapter: (await localImport(join(root, "apps/account-service/src/new-api.ts")))
      .createNewApiAdapter,
    createModelGatewayServer: (await localImport(join(root, "services/model-gateway.ts")))
      .createModelGatewayServer,
    createPublicModelCatalog: (await localImport(join(root, "services/model-catalog/index.ts")))
      .createPublicModelCatalog,
  };
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  return "http://127.0.0.1:" + server.address().port;
}
// 沿用 services/model-gateway.test.ts 的合成授权和 New API 接口，替身只返回指定目录和回显。
async function gateway(modules) {
  let entitled = [];
  const sent = [];
  const adapter = modules.createNewApiAdapter({
    baseUrl: "http://127.0.0.1:4000",
    region: "cn",
    tokenNamespace: "olume-test",
    liveModels: true,
    async fetch(url, init) {
      assert.equal(new URL(url).origin, "http://127.0.0.1:4000");
      const path = new URL(url).pathname;
      if (path === "/v1/models") return Response.json({ data: entitled });
      assert.equal(path, "/v1/responses");
      assert.equal(new Headers(init.headers).get("authorization"), "Bearer sk-synthetic");
      const payload = JSON.parse(Buffer.from(init.body).toString());
      sent.push(payload.model);
      if (!entitled.some(({ id }) => id === payload.model)) {
        return Response.json({ error: { code: "access_denied" } }, { status: 403 });
      }
      return Response.json({ model: payload.model, synthetic: true });
    },
  });
  const url = await listen(
    modules.createModelGatewayServer({
      publicUrl: "http://127.0.0.1",
      bridgeKey: Buffer.alloc(32, 4).toString("base64url"),
      adapters: new Map([["cn-test", adapter]]),
      async bridgeFetch(_, init) {
        const { kind, token } = JSON.parse(init.body);
        assert.equal(token, kind + "-token");
        return Response.json({
          deploymentId: "cn-test",
          sessionId: "test",
          bindingId: "f4884486-15fb-4917-a335-1e94ce846d5f",
          gateway: {
            id: 23,
            username: "synthetic",
            displayName: "合成账户",
            cookie: "session=synthetic",
            apiKey: "sk-synthetic",
          },
        });
      },
    }),
  );
  return {
    sent,
    async models(entries, client) {
      entitled = entries;
      const { path, options } = client.buildModelsSyncRequest(url);
      assert.equal(path, "/api/model-access/models?schemaVersion=5");
      assert.equal(options.cache, "no-store");
      const response = await fetch(url + path, {
        headers: { ...options.headers, Authorization: "Bearer account-token" },
        cache: options.cache,
        redirect: "error",
      });
      assert.equal(response.status, 200);
      return response.json();
    },
    async execute(model, route, revoked = false) {
      assert.equal(route.selected, true);
      assert.equal(route.gateway, true);
      assert.equal(route.wire, "openai-responses");
      const response = await fetch(url + "/gateway/v1/responses", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer inference-token" },
        body: JSON.stringify({ model, input: "合成测试" }),
        redirect: "error",
      });
      if (revoked) {
        assert.equal(response.status, 403);
        assert.equal((await response.json()).error.code, "GATEWAY_ACCESS_DENIED");
        return;
      }
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { model, synthetic: true });
    },
  };
}

const publicHashes = {
  4: "f1bc69db688a8aa0345e7f89cc6549b1ad9f51f23e8f2b841917bcaa0c9698d2",
  5: "9c4d394a298e22713e1596510ef1f0ebd67bc85785b85daeb6600ea5f3a8a40d",
  6: "a4524f3389f751a2fc7a013105861038ef11effc5c3577c6e1b30dc7a19951a1",
};
async function checkPublic(base) {
  for (const [version, hash] of Object.entries(publicHashes)) {
    const url =
      base +
      "/api/model-catalog/catalog?registrySchemaVersion=" +
      version +
      "&registryMedia=1&registryLocalRuntimes=1";
    const response = await fetch(url);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.equal(createHash("sha256").update(body).digest("hex"), hash);
    assert.equal(body.includes(name), version !== "4");
  }
}

function checkSubscription(d, allowed) {
  const route = d.inspect("openai", "codex", name);
  assert.equal(route.selected, allowed);
  assert.equal(route.descriptor, allowed);
  if (allowed) {
    assert.equal(route.auth, "oauth-passthrough");
    assert.equal(route.api, "openai-responses");
    assert.equal(route.upstream, "https://chatgpt.com/backend-api/codex");
    assert.equal(route.gateway, false);
  }
}
async function checkRoster(d, version) {
  d.localCache(rosters[version].listed);
  checkSubscription(d, version === "0.180.0");
  // 同一二进制收到账号的隐藏、可见、失败及撤回清单，模拟分两页到达。
  const row = { id: name, model: name, displayName: "GPT-6.3 Astra" };
  await d.liveList(async () => ({ data: [{ ...row, hidden: true }] }));
  checkSubscription(d, false);
  await d.liveList(async (cursor) => (cursor === null ? { data: [], nextCursor: "2" } : { data: [row] }));
  checkSubscription(d, true);
  await assert.rejects(
    d.liveList(async () => ({ data: [], nextCursor: "loop" })),
    /cursor/,
  );
  checkSubscription(d, true);
  await d.liveList(async () => ({ data: [] }));
  checkSubscription(d, false);
}

async function checkGateway(d, g, corrected, legacy) {
  const rows = [control, name].map((id) => ({ id, supported_endpoint_types: ["openai"] }));
  const response = await g.models(rows, d);
  d.official(response);
  const actual = corrected ? name : control;
  assert.deepEqual(
    response.models.map((m) => m.id),
    corrected ? [control, name] : [control],
  );
  const selected = response.models.find((m) => m.id === actual);
  assert.equal(selected.contextWindow, legacy ? 32768 : 1050000);
  assert.equal(selected.maxOutputTokens, legacy ? 4096 : 128000);
  assert.deepEqual(selected.agents, ["pi"]);
  assert.equal(selected.perAgent.pi.wireProtocol, "openai-completions");
  assert.equal(d.inspect("xd", "pi", name).selected, corrected);
  assert.equal(d.inspect("xd", "codex", name).selected, false);
  assert.equal(d.inspect("xd", "pi", name, false).selected, false);
  checkSubscription(d, false);
  const route = d.inspect("xd", "pi", actual);
  assert.equal(route.descriptor, true);
  assert.equal(route.auth, "gateway-key");
  await g.execute(actual, route);
  assert.deepEqual(g.sent, [actual]);
  // 同名型号的两条来源分别撤权，不能从任一通道推断另一通道的授权。
  await d.liveList(async () => ({ data: [{ model: name, id: name }] }));
  checkSubscription(d, true);
  assert.equal(d.inspect("xd", "pi", name).selected, corrected);
  d.official(await g.models([], d));
  checkSubscription(d, true);
  // 撤权前已选中，撤权后才到达网关，拒绝时不能改走订阅。
  await g.execute(actual, route, true);
  assert.deepEqual(g.sent, [actual, actual]);
  await d.liveList(async () => ({ data: [] }));
  checkSubscription(d, false);
  assert.equal(d.inspect("xd", "pi", actual).selected, false);
  const incompatible = await g.models([{ id: name, supported_endpoint_types: ["anthropic"] }], d);
  assert.deepEqual(incompatible.models, []);
  return { model: actual, path: route.wire };
}

try {
  const candidate = { createNewApiAdapter, createModelGatewayServer, createPublicModelCatalog };
  const old = await historical(previous),
    before = await historical(baseline),
    worker54 = await historical(deployedWorker);
  // 当前公开回包与独立模型部署不能按一个版本号推断。分别装配，避免误判。
  const states = [
    ["0.1.46", old, old],
    ["0.1.55", before, before],
    ["公开新目录+0.1.54模型", candidate, worker54],
    ["候选", candidate, candidate],
  ];
  let active = candidate.createPublicModelCatalog();
  const base = await listen(
    createServer((req, res) => {
      if (!active) return res.writeHead(503).end();
      if (!active.handleHttp(req, res)) res.writeHead(404).end();
    }),
  );
  await checkPublic(base);
  for (const [version, rev] of clients) {
    const d = await client(version, rev);
    const cache = new Map();
    for (const [label, publicModule, worker] of states) {
      active = publicModule.createPublicModelCatalog();
      const source = await d.refresh(base, cache);
      assert.equal(source.source, "remote");
      assert.equal(
        source.revision,
        publicModule === candidate ? "2026-12-22T07:39:22.000Z" : "2026-10-27T15:16:20.193Z",
      );
      await checkRoster(d, version);
      const route = await checkGateway(d, await gateway(worker), worker === candidate, worker === old);
      console.log(
        rev.slice(0, 10),
        version,
        label,
        source.revision,
        "离线样本含 Astra",
        rosters[version].listed.includes(name),
        "官方回环",
        route.model,
        route.path,
      );
    }
    // 两种来源都已撤权。临时失联时保留目录，缓存不得重新授予执行权。
    active = null;
    const offline = await d.refresh(base, cache);
    assert.deepEqual(offline, { source: "cache", revision: "2026-12-22T07:39:22.000Z" });
    checkSubscription(d, false);
    assert.equal(d.inspect("xd", "pi", name).selected, false);
    active = candidate.createPublicModelCatalog();
    const restored = await d.refresh(base, cache);
    assert.deepEqual(restored, { ...offline, source: "remote" });
    checkSubscription(d, false);
    assert.equal(d.inspect("xd", "pi", name).selected, false);
    active = before.createPublicModelCatalog();
    const rollback = await d.refresh(base, cache);
    assert.equal(rollback.revision, "2026-12-22T07:39:22.000Z");
  }
} finally {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise((resolve) => {
          server.close(resolve);
          server.closeAllConnections();
        }),
    ),
  );
  rmSync(work, { recursive: true, force: true });
}
