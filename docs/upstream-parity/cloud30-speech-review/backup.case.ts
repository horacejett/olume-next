import { WebSocketServer } from "ws";
import {
  sessionBody as voiceBody,
  refineBody,
  connect as connectVoice,
  type SessionReply,
} from "./speech-cloud/fixture.ts";
import { readSpeechConfiguration } from "./speech-configuration.ts";

test("独立审查：语音64KiB配置可恢复，超限与FIFO在取得账户锁前失败", async () => {
  const f = await fixture();
  const source = path.join(f.root, "speech.json");
  const config = syntheticSpeechConfiguration(f.env.OLUME_ACCOUNT_PUBLIC_URL);
  const bytes = JSON.stringify(config).padEnd(65536, " ");
  const identity = {
    authority: f.env.OLUME_ACCOUNT_PUBLIC_URL,
    region: "cn" as const,
  };
  await fs.writeFile(source, bytes, { mode: 0o600 });
  await fs.appendFile(
    f.config,
    `\nOLUME_SPEECH_CONFIG_FILE=${JSON.stringify(source)}\n`,
  );
  expect(readSpeechConfiguration(source, identity)).toBeDefined();
  await f.create();
  await f.restore();
  const restored = parseEnv(
    await fs.readFile(path.join(f.target, "config/account.env"), "utf8"),
  );
  expect(await fs.readFile(restored.OLUME_SPEECH_CONFIG_FILE!, "utf8")).toBe(
    bytes,
  );
  expect(
    readSpeechConfiguration(restored.OLUME_SPEECH_CONFIG_FILE, identity),
  ).toBeDefined();
  await fs.appendFile(source, " ");
  expect(() => readSpeechConfiguration(source, identity)).toThrow(
    "SPEECH_CONFIG_UNREADABLE",
  );
  const output = path.join(f.root, "oversized");
  await expect(f.create(output)).rejects.toThrow("CONFIG_ENTRY_MISSING");
  await missing(path.join(output, "COMPLETE"));
  await sourceUnlocked(f.data);
  await expect(
    serve({ ...f.env, OLUME_SPEECH_CONFIG_FILE: source }),
  ).rejects.toThrow("SPEECH_CONFIG_UNREADABLE");
  await sourceUnlocked(f.data);
  if (process.platform !== "win32") {
    const fifo = path.join(f.root, "speech.fifo");
    await execute("/usr/bin/mkfifo", [fifo]);
    await expect(
      serve({ ...f.env, OLUME_SPEECH_CONFIG_FILE: fifo }),
    ).rejects.toThrow("SPEECH_CONFIG_UNREADABLE");
    await sourceUnlocked(f.data);
  }
}, 15000);

test("独立审查：冷恢复仅重定位语音配置，旧票据失效且内存配额重置不能当作持久账本", async () => {
  const f = await fixture();
  const initial = await serve(f.env);
  const before = await initial.login();
  await initial.runtime.close();
  let supplierCalls = 0;
  const supplier = createServer();
  const sockets = new WebSocketServer({ server: supplier });
  sockets.on("connection", (socket, request) => {
    expect(request.headers.authorization).toBe("Bearer SYNTHETIC_ASR_SECRET");
    supplierCalls++;
    socket.on("error", () => {});
    socket.on("message", (bytes, binary) => socket.send(bytes, { binary }));
  });
  supplier.listen(0, "127.0.0.1");
  await once(supplier, "listening");
  cleanups.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    supplier.closeAllConnections();
    await new Promise<void>((resolve) => supplier.close(() => resolve()));
  });
  const address = supplier.address();
  if (!address || typeof address === "string")
    throw new Error("回环供应商未监听");
  const source = path.join(f.root, "speech.json");
  const config = syntheticSpeechConfiguration(f.env.OLUME_ACCOUNT_PUBLIC_URL);
  config.allowedMembershipIds = [before.membership.id];
  config.asr["litellm-qwen3-asr-flash-realtime"].url =
    `ws://127.0.0.1:${address.port}/realtime`;
  config.limits.sessionsPerMinute = 1;
  await fs.writeFile(source, JSON.stringify(config), { mode: 0o640 });
  await fs.appendFile(
    f.config,
    `\nOLUME_SPEECH_CONFIG_FILE=${JSON.stringify(source)}\n`,
  );
  const original = await serve({ ...f.env, OLUME_SPEECH_CONFIG_FILE: source });
  const created = await original.request(
    "/api/voice/sessions",
    before.accessToken,
    voiceBody,
  );
  expect(created.status).toBe(200);
  const old = (await created.json()) as SessionReply;
  expect(
    (
      await original.request(
        "/api/voice/sessions",
        before.accessToken,
        voiceBody,
      )
    ).status,
  ).toBe(429);
  await original.runtime.close();
  await f.create();
  await f.restore();
  await fs.rm(source);
  const restored = parseEnv(
    await fs.readFile(path.join(f.target, "config/account.env"), "utf8"),
  );
  expect(restored.OLUME_SPEECH_CONFIG_FILE).toBe(
    path.join(f.target, "config/speech.json"),
  );
  expect((await fs.stat(restored.OLUME_SPEECH_CONFIG_FILE!)).mode & 0o777).toBe(
    0o600,
  );
  const active = await serve(restored);
  expect(
    (await active.request("/api/voice/sessions", before.accessToken, voiceBody))
      .status,
  ).toBe(401);
  const renewed = await active.login();
  expect(renewed.membership.id).toBe(before.membership.id);
  expect(
    (
      await active.request(
        `/api/voice/sessions/${old.sessionId}/refine?provider=auto`,
        renewed.accessToken,
        refineBody,
      )
    ).status,
  ).toBe(404);
  await expect(
    connectVoice({
      ...old,
      asr: {
        ...old.asr,
        websocketUrl:
          active.base.replace("http", "ws") +
          new URL(old.asr.websocketUrl).pathname,
      },
    }),
  ).rejects.toThrow("HTTP 404");
  expect(supplierCalls).toBe(0);
  const response = await active.request(
    "/api/voice/sessions",
    renewed.accessToken,
    voiceBody,
  );
  expect(response.status).toBe(200);
  const fresh = (await response.json()) as SessionReply;
  const socket = await connectVoice({
    ...fresh,
    asr: {
      ...fresh.asr,
      websocketUrl:
        active.base.replace("http", "ws") +
        new URL(fresh.asr.websocketUrl).pathname,
    },
  });
  cleanups.push(async () => socket.terminate());
  const echoed = once(socket, "message");
  socket.send(Buffer.from("SYNTHETIC_COLD_AUDIO"));
  expect(String((await echoed)[0])).toBe("SYNTHETIC_COLD_AUDIO");
  expect(supplierCalls).toBe(1);
  expect(
    (
      await active.request(
        "/api/voice/sessions",
        renewed.accessToken,
        voiceBody,
      )
    ).status,
  ).toBe(429);
  await active.runtime.close();
  await sourceUnlocked(path.join(f.target, "data"));
}, 15000);
