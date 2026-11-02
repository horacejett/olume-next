import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { parseDesktopIceConfig } from "../../packages/device-link/src/remoteDesktopIceConfig.ts";
import { createTurnCredentialIssuer, readTurnConfiguration } from "./turn.ts";

const now = 1_800_000_000_000;
const secret = "synthetic-turn-secret-for-tests-only-0001";
const configuration = {
  enabled: true,
  urls: [
    "turn:relay.example.test:3478?transport=udp",
    "turn:relay.example.test:3478?transport=tcp",
    "turns:relay.example.test:5349?transport=tcp",
  ],
  sharedSecret: secret,
  ttlSeconds: 600,
};
const principal: CloudPrincipal = {
  ownerId: "synthetic-owner",
  region: "global",
  sessionId: "synthetic-session",
  deviceId: "synthetic-device",
  expiresAt: now + 3600_000,
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("可选 TURN 临时凭据", () => {
  it("未配置或显式关闭时，不产生任何凭据", () => {
    for (const config of [
      undefined,
      { enabled: false },
      { ...configuration, enabled: false },
    ]) {
      expect(createTurnCredentialIssuer(config)(principal, now)).toEqual({
        iceServers: [],
        expiresAt: null,
      });
    }
  });

  it("启用后遵守 coturn HMAC-SHA1/Base64 协议，并被原 v121 客户端接受", () => {
    const result = createTurnCredentialIssuer(configuration)(principal, now);
    // 独立 Python hmac/hashlib 生成的固定协议向量；不是调用被测实现计算期望值。
    expect(result.iceServers).toEqual([
      {
        urls: configuration.urls,
        username:
          "1800000600:7aba2a7511602093367ff13d07ed232d9ebc4b4c4faf230922d712516148dba4",
        credential: "Jhi8GeWI0Ix40ZJthp+2PK8RR7U=",
      },
    ]);
    expect(result.expiresAt).toBe(new Date(now + 600_000).toISOString());
    expect(parseDesktopIceConfig(result, now)).toEqual(result.iceServers);
    for (const privateValue of [
      secret,
      principal.ownerId,
      principal.sessionId,
      principal.deviceId,
    ]) {
      expect(JSON.stringify(result)).not.toContain(privateValue);
    }
  });

  it("凭据不过账户到期时间，且剩余不足三分钟时不发给客户端", () => {
    const issue = createTurnCredentialIssuer(configuration);
    const limited = issue({ ...principal, expiresAt: now + 333_999 }, now);
    expect(limited.expiresAt).toBe(new Date(now + 333_000).toISOString());
    expect(limited.iceServers[0].username?.split(":")[0]).toBe("1800000333");
    expect(parseDesktopIceConfig(limited, now)).toEqual(limited.iceServers);
    for (const remaining of [-1, 0, 120_000, 180_000]) {
      expect(issue({ ...principal, expiresAt: now + remaining }, now)).toEqual({
        iceServers: [],
        expiresAt: null,
      });
    }
  });

  it("owner/区域决定配额化名，同 owner 多设备共享化名；每次领取按当前时间签发", () => {
    const issue = createTurnCredentialIssuer(configuration);
    const username = (identity: CloudPrincipal, at = now) =>
      issue(identity, at).iceServers[0].username!;
    const first = username(principal);
    expect(
      username({ ...principal, deviceId: "second", sessionId: "another" }),
    ).toBe(first);
    expect(
      username({ ...principal, ownerId: "different" }).split(":")[1],
    ).not.toBe(first.split(":")[1]);
    expect(username({ ...principal, region: "cn" }).split(":")[1]).not.toBe(
      first.split(":")[1],
    );
    expect(username(principal, now + 1000).split(":")[0]).toBe("1800000601");
  });

  it.each([
    {},
    { enabled: "true" },
    { ...configuration, sharedSecret: "short" },
    { ...configuration, sharedSecret: secret + "\n" },
    { ...configuration, urls: [] },
    { ...configuration, urls: ["https://invalid.example"] },
    { ...configuration, urls: ["turn:user:password@invalid.example:3478"] },
    { ...configuration, urls: ["turns:relay.example.test:5349?transport=udp"] },
    { ...configuration, urls: Array(5).fill(configuration.urls[0]) },
    { ...configuration, ttlSeconds: 299 },
    { ...configuration, ttlSeconds: 3601 },
    { ...configuration, ttlSeconds: 600.5 },
    { ...configuration, ttlSeconds: NaN },
  ])("配置无效时固定报错，不回显凭据或错误输入", (config) => {
    expect(() => createTurnCredentialIssuer(config)).toThrow(
      /^TURN_CONFIG_INVALID$/,
    );
  });

  it("配置和响应数组修改不会污染下一次签发，重建签发器才应用轮换", () => {
    const source = { ...configuration, urls: [...configuration.urls] };
    const issue = createTurnCredentialIssuer(source);
    source.urls[0] = "turn:wrong.example:3478";
    const first = issue(principal, now);
    first.iceServers[0].urls[0] = "turn:mutated.example:3478";
    expect(issue(principal, now).iceServers[0].urls).toEqual(
      configuration.urls,
    );
    const rotated = createTurnCredentialIssuer({
      ...configuration,
      sharedSecret: secret + "-rotated",
    })(principal, now);
    expect(rotated.iceServers[0].credential).not.toBe(
      issue(principal, now).iceServers[0].credential,
    );
  });

  it("只读外部绝对路径配置，重建后恢复；坏 JSON/缺失文件不给出原文", async () => {
    expect(readTurnConfiguration()).toBeUndefined();
    const directory = await mkdtemp(path.join(tmpdir(), "olume-turn-config-"));
    directories.push(directory);
    const filename = path.join(directory, "turn.json");
    await writeFile(filename, JSON.stringify(configuration), { mode: 0o600 });
    const restored = createTurnCredentialIssuer(
      readTurnConfiguration(filename),
    );
    expect(restored(principal, now)).toEqual(
      createTurnCredentialIssuer(configuration)(principal, now),
    );
    await writeFile(filename, `{ invalid-${secret}`);
    expect(() => readTurnConfiguration(filename)).toThrow(
      /^TURN_CONFIG_UNREADABLE$/,
    );
    expect(() =>
      readTurnConfiguration(path.join(directory, "missing")),
    ).toThrow(/^TURN_CONFIG_UNREADABLE$/);
    expect(() => readTurnConfiguration("relative.json")).toThrow(
      /^TURN_CONFIG_UNREADABLE$/,
    );
  });
});
