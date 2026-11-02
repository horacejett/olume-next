import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  chmodSync,
  unlinkSync,
  symlinkSync,
  mkdirSync,
  renameSync,
} from "node:fs";
import path from "node:path";
import os from "node:os";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import { lockDirectory } from "../../../apps/account-service/src/store.ts";
import { openIdentityKeyring } from "./keyring.ts";
import {
  keyringPersistence,
  KEYRING_FILE,
  KEYRING_MARKER,
} from "./persistence.ts";
const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanups.splice(0).reverse()) close();
});
function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-keyring-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  let now = Date.now(),
    locked = true;
  const unlock = lockDirectory(directory);
  cleanups.push(unlock);
  const options = {
    directory,
    storageKey: Buffer.alloc(32, 21),
    issuer: "https://account.example.invalid",
    region: "cn" as const,
    now: () => now,
    assertLocked: () => {
      if (!locked) throw Error("未持锁");
    },
  };
  const claims = () => ({
    typ: "identity-card",
    iss: options.issuer,
    aud: "cindy-provider-share",
    region: "cn",
    sub: "synthetic-membership",
    name: "合成",
    picture: null,
    purpose: "share-link",
    nonce: "synthetic",
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + 300,
  });
  return {
    directory,
    options,
    claims,
    file: path.join(directory, KEYRING_FILE),
    marker: path.join(directory, KEYRING_MARKER),
    advance(ms: number) {
      now += ms;
    },
    unlock() {
      locked = false;
      unlock();
    },
  };
}
describe("名片keyring / 加密、重启、轮换、恢复", () => {
  it("Given WebCrypto签名失败，Then 本次和后续名片全部拒绝且ready=false", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!;
    vi.spyOn(crypto.subtle, "sign").mockRejectedValueOnce(
      Error("合成签名故障"),
    );
    await expect(ring.sign(f.claims())).rejects.toThrow("名片签名失败");
    expect(ring.ready()).toBe(false);
    expect(() => ring.readKeys()).toThrow();
    await expect(ring.sign(f.claims())).rejects.toThrow();
  });

  it("Given 未初始化，Then 不自动生成；显式初始化后key/kid和JWKS重启稳定且磁盘无明文私钥", async () => {
    const f = fixture();
    expect(await openIdentityKeyring(f.options)).toBeUndefined();
    const ring = (await openIdentityKeyring(f.options, true))!,
      before = ring.summary(),
      keys = ring.readKeys();
    const bytes = readFileSync(f.file),
      state = keyringPersistence(f.options).load()!;
    expect(bytes.includes(Buffer.from("PRIVATE KEY"))).toBe(false);
    expect(bytes.includes(Buffer.from(state.current.privatePem))).toBe(false);
    expect(bytes.includes(Buffer.from(before.kid))).toBe(false);
    expect(bytes.includes(Buffer.from(f.options.issuer))).toBe(false);
    expect(JSON.stringify(keys)).not.toContain("private");
    ring.close();
    const restarted = (await openIdentityKeyring(f.options))!;
    expect(restarted.summary()).toEqual(before);
    expect(restarted.readKeys()).toEqual(keys);
    const token = await restarted.sign(f.claims());
    expect(decodeProtectedHeader(token).kid).toBe(before.kid);
    expect(
      (
        await jwtVerify(token, createLocalJWKSet(keys), {
          algorithms: ["RS256"],
          issuer: f.options.issuer,
          audience: "cindy-provider-share",
        })
      ).payload.sub,
    ).toBe("synthetic-membership");
  });
  it("Given 正常轮换，Then 当前kid变化、旧私钥移除、旧公钥跨重启保留到五分钟结束", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!,
      token = await ring.sign(f.claims());
    const old = keyringPersistence(f.options).load()!;
    const changed = await ring.rotate();
    expect(changed.kid).not.toBe(old.current.key.kid);
    expect(changed.revision).toBe(2);
    const state = keyringPersistence(f.options).load()!;
    expect(JSON.stringify(state)).not.toContain(old.current.privatePem);
    expect(state.previous[0]!.key.kid).toBe(old.current.key.kid);
    expect(ring.readKeys().keys).toHaveLength(2);
    ring.close();
    const restarted = (await openIdentityKeyring(f.options))!;
    await expect(
      jwtVerify(token, createLocalJWKSet(restarted.readKeys())),
    ).resolves.toBeDefined();
    const current = await restarted.sign(f.claims());
    expect(decodeProtectedHeader(current).kid).toBe(changed.kid);
    f.advance(300_001);
    expect(restarted.readKeys().keys).toHaveLength(1);
    expect(keyringPersistence(f.options).load()!.previous).toEqual([]);
    await expect(
      jwtVerify(token, createLocalJWKSet(restarted.readKeys())),
    ).rejects.toThrow();
    restarted.close();
    expect(
      (await openIdentityKeyring(f.options))!.readKeys().keys,
    ).toHaveLength(1);
  });
  it.each(["key", "issuer", "region", "ciphertext", "marker"] as const)(
    "Given %s错误或损坏，Then 拒绝打开且不重生成",
    async (mode) => {
      const f = fixture(),
        ring = (await openIdentityKeyring(f.options, true))!;
      ring.close();
      let options = { ...f.options };
      if (mode === "key") options.storageKey = Buffer.alloc(32, 22);
      if (mode === "issuer") options.issuer = "https://foreign.example.invalid";
      if (mode === "region") options = { ...options, region: "global" as "cn" };
      if (mode === "ciphertext") {
        const bytes = readFileSync(f.file);
        bytes[bytes.length - 1] ^= 1;
        writeFileSync(f.file, bytes);
      }
      if (mode === "marker") writeFileSync(f.marker, "mismatch");
      const before = readFileSync(f.file);
      await expect(openIdentityKeyring(options, true)).rejects.toThrow();
      expect(readFileSync(f.file)).toEqual(before);
    },
  );
  it("Given marker存在但密文丢失，Then 显式初始化也不能掩盖丢失；缺marker只修复原实例", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!,
      kid = ring.summary().kid;
    ring.close();
    unlinkSync(f.marker);
    expect((await openIdentityKeyring(f.options))!.summary().kid).toBe(kid);
    unlinkSync(f.file);
    await expect(openIdentityKeyring(f.options, true)).rejects.toThrow("丢失");
  });
  it("Given 数据文件软链接或过宽权限，Then 不读取秘密或写入链接目标", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!;
    ring.close();
    const saved = f.file + ".saved";
    renameSync(f.file, saved);
    symlinkSync(saved, f.file);
    await expect(openIdentityKeyring(f.options)).rejects.toThrow();
    unlinkSync(f.file);
    renameSync(saved, f.file);
    if (process.platform !== "win32") {
      chmodSync(f.file, 0o644);
      await expect(openIdentityKeyring(f.options)).rejects.toThrow("权限");
    }
  });
  it("Given 已关闭或锁已释放，Then 签名与能力准备状态都失败关闭", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!;
    expect(() => lockDirectory(f.directory)).toThrow();
    f.unlock();
    expect(ring.ready()).toBe(false);
    await expect(ring.sign(f.claims())).rejects.toThrow("未持锁");
  });
  it("Given 轮换持久化失败，Then 不发布新kid并停用该实例", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!,
      before = readFileSync(f.file);
    renameSync(f.file, f.file + ".saved");
    mkdirSync(f.file);
    await expect(ring.rotate()).rejects.toThrow("提交失败");
    expect(ring.ready()).toBe(false);
    await expect(ring.sign(f.claims())).rejects.toThrow();
    rmSync(f.file, { recursive: true });
    renameSync(f.file + ".saved", f.file);
    expect(readFileSync(f.file)).toEqual(before);
  });
  it("Given 时钟回退，Then 不让已过期公钥或新签名复活", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!;
    f.advance(-1);
    expect(ring.ready()).toBe(false);
    await expect(ring.sign(f.claims())).rejects.toThrow();
  });
  it("Given 完整keyring移动到新目录，Then issuer/region不变时保留相同密钥", async () => {
    const f = fixture(),
      ring = (await openIdentityKeyring(f.options, true))!;
    await ring.rotate();
    const target = mkdtempSync(
      path.join(os.tmpdir(), "olume-keyring-restore-"),
    );
    cleanups.push(() => rmSync(target, { recursive: true, force: true }));
    copyFileSync(f.file, path.join(target, KEYRING_FILE));
    copyFileSync(f.marker, path.join(target, KEYRING_MARKER));
    const restored = (await openIdentityKeyring({
      ...f.options,
      directory: target,
    }))!;
    expect(restored.summary()).toEqual(ring.summary());
    expect(restored.readKeys()).toEqual(ring.readKeys());
  });
});
