// 集成回归：真实生产 HTML/HTTP/PKCE，原 no-referrer 导致 Chromium Origin:null。
// 四个宽窄/主题场景涵盖显式绑定、错误恢复、网关离线登录和过期重新打开；仅合成账户，显式 Chromium。
import { createRequire } from "node:module";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createAccountService } from "../src/service.ts";
import { createAccountHttpServer } from "../src/http-server.ts";
import { createStateStore } from "../src/store.ts";
import { createSessions, digest } from "../src/sessions.ts";
import { ServiceError, type GatewayAdapter } from "../src/contracts.ts";

// 复用 Desktop 已有的开发依赖；账户服务运行时不依赖浏览器。
const { chromium } = createRequire(
  new URL("../../desktop/package.json", import.meta.url),
)("playwright-core") as typeof import("playwright-core");
const installed = chromium.executablePath();
const executablePath = existsSync(installed)
  ? installed
  : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({ executablePath, headless: true });
const results: unknown[] = [];
const out = process.argv[2] ?? ".codex-audit/account-independent-login/ui";
mkdirSync(out, { recursive: true });
try {
  for (const colorScheme of ["light", "dark"] as const)
    for (const width of [1280, 390]) {
      const store = createStateStore();
      let offline = false;
      let time = Date.now();
      const gatewayAccount = {
        id: 1,
        username: "synthetic",
        displayName: "合成身份",
        cookie: "SYNTHETIC_COOKIE",
        apiKey: "SYNTHETIC_KEY",
      };
      const gateway: GatewayAdapter = {
        async login() {
          if (offline) throw new ServiceError("GATEWAY_UNAVAILABLE", 502);
          return gatewayAccount;
        },
        async authenticateIdentity(username, password) {
          if (offline) throw new ServiceError("GATEWAY_UNAVAILABLE", 502);
          if (username !== "synthetic" || password !== "SYNTHETIC_GATEWAY")
            throw new ServiceError("INVALID_CREDENTIALS", 401);
          return { id: 1 };
        },
        async models() {
          throw new ServiceError("GATEWAY_UNAVAILABLE", 502);
        },
        async usage() {
          return {};
        },
        async infer() {
          return new Response("unused");
        },
      };
      const config = {
        publicUrl: "http://localhost",
        handle: async (r: Request) =>
          r.url.includes("/auth/callback")
            ? new Response("<h1>合成回调已收到</h1>", {
                headers: { "Content-Type": "text/html" },
              })
            : handle(r),
      };
      const server = createAccountHttpServer(config);
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw Error("port");
      const origin = "http://127.0.0.1:" + address.port;
      config.publicUrl = origin;
      const options = {
        store,
        gateway,
        publicUrl: origin,
        region: "cn" as const,
        signingKey: new Uint8Array(32).fill(8),
        deployment: { id: "synthetic", url: "https://gateway.example.invalid" },
        now: () => time,
      };
      const sessions = createSessions({ ...options, issuer: origin });
      const subject = await sessions.register(gatewayAccount);
      const handle = createAccountService(options);
      const context = await browser.newContext({
        viewport: { width, height: 900 },
        colorScheme,
      });
      await context.route("**/*", (r) =>
        r
          .request()
          .url()
          .startsWith(origin + "/")
          ? r.continue()
          : r.abort(),
      );
      const page = await context.newPage();
      page.setDefaultTimeout(4000);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const verifier = "v".repeat(64);
      const authorize = () =>
        origin +
        "/api/auth/account/authorize?" +
        new URLSearchParams({
          device_id: "synthetic-ui",
          client_type: "desktop",
          client_state: "ui",
          code_challenge_method: "S256",
          code_challenge: digest(verifier),
          redirect_uri: origin + "/auth/callback",
        });
      try {
        await page.goto(authorize());
        await page.getByText("为现有身份设置独立密码", { exact: true }).click();
        await page.locator("#enroll-username").fill("synthetic");
        await page.locator("#enroll-password").fill("SYNTHETIC_GATEWAY");
        await page.locator("#login").fill("ui.owner");
        await page.locator("#new-password").fill("SYNTHETIC browser password");
        await page.locator("#confirm-password").fill("wrong");
        await page
          .getByRole("button", { name: "验证并设置独立密码", exact: true })
          .click();
        await page.getByRole("alert").waitFor();
        assert.equal(await page.locator("#enroll-password").inputValue(), "");
        await page.screenshot({
          path: `${out}/${colorScheme}-${width}-error.png`,
          fullPage: true,
        });
        await page.locator("#enroll-username").fill("synthetic");
        await page.locator("#enroll-password").fill("SYNTHETIC_GATEWAY");
        await page.locator("#login").fill("ui.owner");
        await page.locator("#new-password").fill("SYNTHETIC browser password");
        await page
          .locator("#confirm-password")
          .fill("SYNTHETIC browser password");
        await page
          .getByRole("button", { name: "验证并设置独立密码", exact: true })
          .click();
        await page.waitForURL("**/auth/callback?**");
        offline = true;
        await page.goto(authorize());
        await page
          .getByText("使用独立 OLUME 密码登录", { exact: true })
          .click();
        await page.locator("#local-username").fill("ui.owner");
        await page
          .locator("#local-password")
          .fill("SYNTHETIC browser password");
        await page
          .getByRole("button", { name: "使用 OLUME 密码登录", exact: true })
          .click();
        await page.waitForURL("**/auth/callback?**");
        const code = new URL(page.url()).searchParams.get("code");
        const exchanged = await fetch(origin + "/api/auth/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            grantType: "authorization_code",
            code,
            codeVerifier: verifier,
            deviceId: "synthetic-ui",
          }),
        });
        assert.equal(exchanged.status, 200);
        const pair = await exchanged.json();
        assert.equal(
          pair.membership.id,
          store.read().accounts[subject].membership.id,
        );
        await page.goto(authorize());
        time += 301_000;
        await page.locator("#gateway-username").fill("synthetic");
        await page.locator("#gateway-password").fill("SYNTHETIC_GATEWAY");
        await page
          .getByRole("button", { name: "使用通道账户登录", exact: true })
          .click();
        await page.getByRole("link", { name: "重新打开登录表单" }).click();
        await page.locator("#gateway-username").waitFor();
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        // 浏览器 Cookie 自身到期时不能复用旧表单，但应给出返回应用的恢复说明。
        await context.clearCookies();
        await page.locator("#gateway-username").fill("synthetic");
        await page.locator("#gateway-password").fill("SYNTHETIC_GATEWAY");
        await page
          .getByRole("button", { name: "使用通道账户登录", exact: true })
          .click();
        await page.getByRole("alert").waitFor();
        await page
          .getByText("该登录请求已失效，请回到应用重新发起登录。", {
            exact: true,
          })
          .waitFor();
        assert.deepEqual(errors, []);
        results.push({
          colorScheme,
          width,
          enrollment: true,
          errorRecovery: true,
          offlineLoginSameOwner: true,
          expiryRestart: true,
          missingCookieRecovery: true,
        });
      } finally {
        await context.close();
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
      }
    }
  writeFileSync(
    out + "/summary.json",
    JSON.stringify(
      {
        engine: "chromium",
        version: browser.version(),
        executablePath,
        results,
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({
      engine: "chromium",
      version: browser.version(),
      passed: results.length,
    }),
  );
} finally {
  await browser.close();
}
