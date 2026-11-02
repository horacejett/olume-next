import {
  connect as connectVoice,
  type SessionReply,
} from "./speech-cloud/fixture.ts";

test("独立审查：真实注销中断已开始的润色流，未使用票据不能再访问供应商", async () => {
  const initial = await fixture();
  const alice = await initial.login("alice", "speech-stream");
  const bob = await initial.login("bob", "speech-denied");
  await initial.runtime.close();
  let supplierClosed = false;
  let refineCalls = 0;
  let socketCalls = 0;
  const supplier = createServer((request, response) => {
    request.resume();
    expect(request.headers.authorization).toBe(
      "Bearer SYNTHETIC_REFINER_SECRET",
    );
    refineCalls++;
    response.once("close", () => {
      supplierClosed = true;
    });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"SYNTHETIC"}}]}\n\n');
  });
  const sockets = new WebSocketServer({ server: supplier });
  sockets.on("connection", (socket) => {
    socketCalls++;
    socket.on("error", () => {});
  });
  supplier.listen(0, "127.0.0.1");
  await once(supplier, "listening");
  cleanup.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    supplier.closeAllConnections();
    await new Promise<void>((resolve) => supplier.close(() => resolve()));
  });
  const address = supplier.address();
  if (!address || typeof address === "string")
    throw new Error("回环供应商未监听");
  const config = syntheticSpeechConfiguration(initial.config.publicUrl);
  config.allowedMembershipIds = [alice.membership.id];
  config.asr["litellm-qwen3-asr-flash-realtime"].url =
    `ws://127.0.0.1:${address.port}/realtime`;
  config.refiner.url = `http://127.0.0.1:${address.port}/chat`;
  config.limits.gatewayTimeoutMs = 5000;
  const filename = path.join(initial.root, "speech.json");
  await writeFile(filename, JSON.stringify(config), { mode: 0o600 });
  const active = await fixture(initial.root, false, undefined, {
    speechConfigurationFile: filename,
  });
  expect(
    (await active.request("/api/voice/sessions", bob.accessToken, voiceBody))
      .status,
  ).toBe(403);
  const allocated = await active.request(
    "/api/voice/sessions",
    alice.accessToken,
    voiceBody,
  );
  expect(allocated.status).toBe(200);
  const session = (await allocated.json()) as SessionReply;
  const route = `/api/voice/sessions/${session.sessionId}/refine?provider=auto`;
  const refined = await active.request(route, alice.accessToken, refineBody);
  expect(refined.status).toBe(200);
  const body = refined.text().then(
    () => "completed",
    () => "interrupted",
  );
  expect(
    (
      await active.request("/api/auth/logout", alice.accessToken, {
        refreshToken: alice.refreshToken,
      })
    ).status,
  ).toBe(200);
  expect(await body).toBe("interrupted");
  await expect.poll(() => supplierClosed, { timeout: 2000 }).toBe(true);
  await expect(
    connectVoice({
      ...session,
      asr: {
        ...session.asr,
        websocketUrl:
          active.base.replace("http", "ws") +
          new URL(session.asr.websocketUrl).pathname,
      },
    }),
  ).rejects.toThrow("HTTP 401");
  expect(refineCalls).toBe(1);
  expect(socketCalls).toBe(0);
  expect(
    (await active.request(route, alice.accessToken, refineBody)).status,
  ).toBe(401);
  const renewed = await active.login("alice", "speech-renewed");
  expect(
    (await active.request(route, renewed.accessToken, refineBody)).status,
  ).toBe(404);
  expect(refineCalls).toBe(1);
}, 15000);
