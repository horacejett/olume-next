test("独立审查：落盘变更不漂移正在运行的app与准入，重启后整体切换到新配置", async () => {
  const first = await fixture();
  const alice = await first.login("alice", "config-a");
  const bob = await first.login("bob", "config-b");
  await first.runtime.close();
  const filename = path.join(first.root, "oauth.json");
  const configuration = (member: string, suffix: string) => ({
    schemaVersion: 1,
    enabled: true,
    authority: first.config.publicUrl,
    region: "cn",
    providers: {
      jira: {
        clientId: `SYNTHETIC_CLIENT_${suffix}`,
        clientSecret: `SYNTHETIC_SECRET_${suffix}`,
        redirectUris: ["http://127.0.0.1:4111/callback"],
        allowedMembershipIds: [member],
      },
    },
  });
  await writeFile(
    filename,
    JSON.stringify(configuration(alice.membership.id, "OLD")),
    { mode: 0o600 },
  );
  const calls: unknown[] = [];
  const nativeFetch = globalThis.fetch;
  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) => {
      const target = new URL(String(input));
      if (target.href === "https://auth.atlassian.com/oauth/token") {
        calls.push(JSON.parse(String(init?.body)));
        return Promise.resolve(
          Response.json({ access_token: "SYNTHETIC_ACCESS", expires_in: 300 }),
        );
      }
      expect(target.hostname).toBe("127.0.0.1");
      return nativeFetch(input, init);
    });
  cleanup.push(async () => spy.mockRestore());
  const route = "/api/integrations/jira/oauth/exchange";
  const body = {
    code: "SYNTHETIC_CODE",
    redirectUri: "http://127.0.0.1:4111/callback",
  };
  const active = await fixture(first.root, false, undefined, {
    oauthConfigurationFile: filename,
  });
  await writeFile(
    filename,
    JSON.stringify(configuration(bob.membership.id, "NEW")),
  );
  expect((await active.request(route, alice.accessToken, body)).status).toBe(
    200,
  );
  expect((await active.request(route, bob.accessToken, body)).status).toBe(403);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({
    client_id: "SYNTHETIC_CLIENT_OLD",
    client_secret: "SYNTHETIC_SECRET_OLD",
  });
  await active.runtime.close();
  const restarted = await fixture(first.root, false, undefined, {
    oauthConfigurationFile: filename,
  });
  expect((await restarted.request(route, alice.accessToken, body)).status).toBe(
    403,
  );
  expect((await restarted.request(route, bob.accessToken, body)).status).toBe(
    200,
  );
  expect(calls).toHaveLength(2);
  expect(calls[1]).toMatchObject({
    client_id: "SYNTHETIC_CLIENT_NEW",
    client_secret: "SYNTHETIC_SECRET_NEW",
  });
});
