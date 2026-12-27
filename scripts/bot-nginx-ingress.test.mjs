import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createNginxIngress } from "./bot-nginx-ingress.mjs";

const isolated = process.platform === "linux" && process.getuid() > 0 &&
  Object.values(networkInterfaces()).flat().every(address => address.internal);

test("独立回环中仅停新签发，详细路由不漂移，提前撤回和配置变化均有明确结果",
  { skip: !isolated && "仅普通用户的独立 Linux 回环环境可运行", timeout: 15_000 }, async t => {
    const workspace = await mkdtemp(path.join(tmpdir(), "synthetic-nginx-handoff-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    for (const [port, backend] of [[8787, "account"], [8790, "model"], [8793, "bot"]]) {
      const server = createServer((request, response) => {
        response.writeHead(backend === "bot" ? 401 : 200, { "X-Test-Backend": backend });
        response.end();
      });
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
      t.after(() => server.close());
    }

    const ingress = await createNginxIngress(workspace, [], process.pid);
    try {
      const check = async (route, status, backend, method = "GET") => {
        const response = await fetch(ingress.origin + route, {
          method, headers: { Connection: "close" }, signal: AbortSignal.timeout(2000),
        });
        assert.equal(response.status, status, route);
        assert.equal(response.headers.get("X-Test-Backend"), backend, route);
        await response.body?.cancel();
      };
      const avatar = "/api/oss/presign-put";
      const media = "/v1/conversations/synthetic/media";
      await check(avatar, 401, "bot", "POST");
      await check(media, 401, "bot", "POST");
      await ingress.holdTickets();
      await check(avatar, 503, null, "POST");
      await check(media, 503, null, "POST");
      await check(media + "/synthetic?preview=1", 503, null);
      await check(media + "/synthetic/complete", 401, "bot", "POST");
      await check("/objects/synthetic", 401, "bot", "PUT");
      await check("/public/avatars/synthetic", 401, "bot");
      await check("/chat-invite/join", 401, "bot");
      await check("/v1/conversations/synthetic/messages", 401, "bot", "POST");
      for (const route of ["/v1", "/objects", "/public/avatars", "/api/auth/token", "/api/device-link/devices"])
        await check(route, 200, "account");
      await check("/api/model-access/models", 200, "model");
      await check("/gateway/v1/chat/completions", 200, "model", "POST");
      await check("/desktop-updates/manifest-darwin-arm64.json", 404, null);
      await assert.rejects(ingress.pause(), /票据/);

      const file = path.join(workspace, "nginx.conf");
      const original = await readFile(file, "utf8");
      await writeFile(file, original + "\n");
      await assert.rejects(ingress.finish(), { code: "ERR_ASSERTION" });
      await check(avatar, 503, null, "POST");
      await writeFile(file, original);
      await ingress.finish();
      await check(media, 401, "bot", "POST");
    } finally {
      await ingress.close();
    }
  });
