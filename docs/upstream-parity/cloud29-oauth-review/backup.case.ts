import { readOAuthConfiguration } from "./oauth-broker/config.ts";

test("独立审查：64KiB边界在运行时和冷备一致，超限及损坏配置不产生完成标记", async () => {
  const f = await fixture();
  const source = path.join(f.root, "oauth.json");
  const config = {
    schemaVersion: 1,
    enabled: true,
    authority: f.env.OLUME_ACCOUNT_PUBLIC_URL,
    region: "cn",
    providers: {
      jira: {
        clientId: "SYNTHETIC_CLIENT",
        clientSecret: "SYNTHETIC_SECRET",
        redirectUris: ["http://127.0.0.1:4111/callback"],
        allowedMembershipIds: ["synthetic-member"],
      },
    },
  };
  const identity = {
    authority: f.env.OLUME_ACCOUNT_PUBLIC_URL,
    region: "cn" as const,
  };
  const bytes = JSON.stringify(config).padEnd(65536, " ");
  await fs.writeFile(source, bytes, { mode: 0o600 });
  await fs.appendFile(
    f.config,
    `\nOLUME_OAUTH_BROKER_CONFIG_FILE=${JSON.stringify(source)}\n`,
  );
  expect(readOAuthConfiguration(source, identity)).toBeDefined();
  await f.create();
  await f.verify();
  await f.restore();
  const restored = parseEnv(
    await fs.readFile(path.join(f.target, "config/account.env"), "utf8"),
  );
  expect(
    await fs.readFile(restored.OLUME_OAUTH_BROKER_CONFIG_FILE!, "utf8"),
  ).toBe(bytes);
  expect(
    readOAuthConfiguration(restored.OLUME_OAUTH_BROKER_CONFIG_FILE, identity),
  ).toBeDefined();
  await fs.appendFile(source, " ");
  expect(() => readOAuthConfiguration(source, identity)).toThrow(
    "OAUTH_CONFIG_UNREADABLE",
  );
  const oversized = path.join(f.root, "oversized");
  await expect(f.create(oversized)).rejects.toThrow("CONFIG_ENTRY_MISSING");
  await missing(path.join(oversized, "COMPLETE"));
  await sourceUnlocked(f.data);

  const secret = "SYNTHETIC_PRIVATE_VALUE_INVALID_JSON";
  await fs.writeFile(source, `{"clientSecret":"${secret}",}`);
  const malformed = path.join(f.root, "malformed");
  const result = await execute(process.execPath, [
    path.join(release, "full-backup.mjs"),
    "create",
    "--release",
    release,
    "--config",
    f.config,
    "--key-file",
    f.key,
    "--output",
    malformed,
  ]).then(
    () => {
      throw new Error("损坏配置不应成功");
    },
    (error) => error as { code: number; stdout: string; stderr: string },
  );
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("云服务冷备份操作失败");
  for (const value of [secret, source, f.config])
    expect(result.stdout + result.stderr).not.toContain(value);
  await missing(path.join(malformed, "COMPLETE"));
  await sourceUnlocked(f.data);
}, 15000);

test("独立审查：移除原OAuth文件后仅用恢复配置启动，真实会员登录及回环服务商调用继续工作", async () => {
  const f = await fixture();
  const initial = await serve(f.env);
  const before = await initial.login();
  await initial.runtime.close();
  const source = path.join(f.root, "oauth.json");
  const secret = "SYNTHETIC_RESTORED_APP_SECRET";
  const config = {
    schemaVersion: 1,
    enabled: true,
    authority: f.env.OLUME_ACCOUNT_PUBLIC_URL,
    region: "cn",
    providers: {
      jira: {
        clientId: "SYNTHETIC_CLIENT",
        clientSecret: secret,
        redirectUris: ["http://127.0.0.1:4111/callback"],
        allowedMembershipIds: [before.membership.id],
      },
    },
  };
  await fs.writeFile(source, JSON.stringify(config), { mode: 0o640 });
  await fs.appendFile(
    f.config,
    `\nOLUME_OAUTH_BROKER_CONFIG_FILE=${JSON.stringify(source)}\n`,
  );
  await f.create();
  await f.restore();
  await fs.rm(source);
  const restored = parseEnv(
    await fs.readFile(path.join(f.target, "config/account.env"), "utf8"),
  );
  expect(restored.OLUME_OAUTH_BROKER_CONFIG_FILE).toBe(
    path.join(f.target, "config/oauth-broker.json"),
  );
  expect(
    (await fs.stat(restored.OLUME_OAUTH_BROKER_CONFIG_FILE!)).mode & 0o777,
  ).toBe(0o600);

  const calls: Array<{
    path: string;
    contentType: string | undefined;
    body: unknown;
  }> = [];
  const provider = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    calls.push({
      path: request.url!,
      contentType: request.headers["content-type"],
      body: JSON.parse(Buffer.concat(chunks).toString()),
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        access_token: "SYNTHETIC_ACCESS",
        refresh_token: "SYNTHETIC_REFRESH",
        expires_in: 300,
      }),
    );
  });
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  cleanups.push(
    () =>
      new Promise<void>((resolve, reject) => {
        provider.close((error) => (error ? reject(error) : resolve()));
        provider.closeAllConnections();
      }),
  );
  const address = provider.address();
  if (!address || typeof address === "string")
    throw new Error("回环服务商未监听");
  const nativeFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const target = new URL(String(input));
    if (target.href === "https://auth.atlassian.com/oauth/token") {
      return nativeFetch(
        `http://127.0.0.1:${address.port}${target.pathname}`,
        init,
      );
    }
    expect(target.hostname).toBe("127.0.0.1");
    return nativeFetch(input, init);
  });
  const active = await serve(restored);
  const route = "/api/integrations/jira/oauth/exchange";
  const body = {
    code: "SYNTHETIC_CODE",
    redirectUri: "http://127.0.0.1:4111/callback",
  };
  expect((await active.request(route, before.accessToken, body)).status).toBe(
    401,
  );
  expect(calls).toHaveLength(0);
  const current = await active.login();
  expect(current.membership.id).toBe(before.membership.id);
  expect((await active.request(route, current.accessToken, body)).status).toBe(
    200,
  );
  expect(calls).toEqual([
    {
      path: "/oauth/token",
      contentType: "application/json; charset=utf-8",
      body: {
        grant_type: "authorization_code",
        client_id: "SYNTHETIC_CLIENT",
        client_secret: secret,
        code: body.code,
        redirect_uri: body.redirectUri,
      },
    },
  ]);
  await active.runtime.close();
  await sourceUnlocked(path.join(f.target, "data"));
}, 15000);
