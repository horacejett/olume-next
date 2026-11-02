import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { ownerKey } from "./directory.ts";
import {
  ProviderShareError,
  ProviderShareStore,
  fields,
  invitationDigest,
  string,
  type ShareDevice,
  type SharePerson,
} from "./provider-share-store.ts";
import { providerSharePage } from "./provider-share-page.ts";
import type { ProviderDelegationOptions } from "./provider-delegations.ts";

import type { ReadProviderAccountStatus } from "./provider-account-status.ts";

export const PROVIDER_SHARE_PATH = "/api/device-link/provider-shares";
export interface ProviderSharingOptions {
  /** 只读同步会话核验；relay-only宿主必须提供，已配置direct时复用其同一核验器。 */
  isSessionActive?: ProviderDelegationOptions["isSessionActive"];
  /** 名片签名故障后，新的能力声明与已有分享操作同时关闭。 */
  available?(): boolean;
  /** 持久账户安全代次；不能用某一session有效性代替owner撤销状态。 */
  readAccountStatus: ReadProviderAccountStatus;
  /** 同步读取真实账户当前状态；配置后才开放O/M委派及直接信令。 */
  direct?: { isSessionActive: ProviderDelegationOptions["isSessionActive"] };
  /** 固定公开服务根地址；不能从 Host/X-Forwarded-* 或邀请参数推断。 */
  publicBaseUrl: string;
  /** 已发布的真实下载页；未提供时不渲染虚构下载入口。 */
  downloadUrl?: string;
  identity: {
    issuer: string;
    /** 仅受信发行者的当前公开 RSA JWKS；不从 JWT 的 jku/x5u 下载。 */
    readKeys(): JSONWebKeySet | Promise<JSONWebKeySet>;
    /** 回查会话与真实账户关系后返回 membershipId，不接受客户端自报。 */
    readSubject(principal: Readonly<CloudPrincipal>): string | Promise<string>;
  };
  /** 仅合成测试注入；真实服务使用系统时钟。 */
  now?: () => number;
}

export class ProviderSharing {
  readonly store: ProviderShareStore;
  readonly publicBaseUrl: string;
  readonly page: ReturnType<typeof providerSharePage>;
  private readonly rates = new Map<string, { until: number; count: number }>();
  private readonly now: () => number;
  constructor(
    directory: string,
    private readonly options: ProviderSharingOptions,
  ) {
    const base = new URL(options.publicBaseUrl);
    if (
      base.username ||
      base.password ||
      base.search ||
      base.hash ||
      !["https:", "http:"].includes(base.protocol) ||
      (base.protocol === "http:" &&
        !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname))
    )
      throw Error("分享公开地址无效");
    if (
      typeof options.readAccountStatus !== "function" ||
      !options.identity.issuer ||
      typeof options.identity.readKeys !== "function" ||
      typeof options.identity.readSubject !== "function"
    )
      throw Error("分享身份适配缺失");
    this.publicBaseUrl = base.toString().replace(/\/$/, "");
    this.page = providerSharePage(this.publicBaseUrl, options.downloadUrl);
    this.now = options.now ?? Date.now;
    this.store = new ProviderShareStore(directory, this.now, options.readAccountStatus);
  }
  ready(): boolean {
    try { return this.options.available?.() ?? true; } catch { return false; }
  }
  assertReady(): void { if (!this.ready()) throw new ProviderShareError("SERVICE_UNAVAILABLE"); }
  private limit(actor: CloudPrincipal): void {
    const now = performance.now();
    for (const [key, rate] of this.rates)
      if (rate.until <= now) this.rates.delete(key);
    const key = ownerKey(actor),
      rate = this.rates.get(key);
    if ((!rate && this.rates.size >= 1024) || (rate?.count ?? 0) >= 120)
      throw new ProviderShareError("RATE_LIMITED");
    this.rates.set(key, {
      until: rate?.until ?? now + 60_000,
      count: (rate?.count ?? 0) + 1,
    });
  }
  private async verify(
    card: unknown,
    purpose: string,
    nonce: string,
    actor: CloudPrincipal,
  ): Promise<SharePerson> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.verifyCard(card, purpose, nonce, actor),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new ProviderShareError("PROVIDER_SHARE_IDENTITY_INVALID")),
            5000,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private async verifyCard(
    card: unknown,
    purpose: string,
    nonce: string,
    actor: CloudPrincipal,
  ): Promise<SharePerson> {
    try {
      const token = string(card, 8192);
      const subject = await this.options.identity.readSubject({ ...actor });
      string(subject, 128);
      const keys = await this.options.identity.readKeys();
      if (
        !Array.isArray(keys.keys) ||
        keys.keys.length < 1 ||
        keys.keys.length > 16 ||
        keys.keys.some(
          (key) =>
            key.kty !== "RSA" ||
            ["d", "p", "q", "dp", "dq", "qi", "oth"].some(
              (name) => name in key,
            ),
        )
      )
        throw Error("非公开RSA密钥");
      const { payload, protectedHeader } = await jwtVerify(
        token,
        createLocalJWKSet(keys),
        {
          algorithms: ["RS256"],
          issuer: this.options.identity.issuer,
          audience: "cindy-provider-share",
          subject,
          requiredClaims: ["iat", "exp", "sub", "iss", "aud"],
          currentDate: new Date(this.now()),
        },
      );
      const now = Math.floor(this.now() / 1000);
      if (
        typeof protectedHeader.kid !== "string" ||
        !protectedHeader.kid ||
        payload.typ !== "identity-card" ||
        payload.purpose !== purpose ||
        payload.nonce !== nonce ||
        payload.region !== actor.region ||
        !Number.isSafeInteger(payload.iat) ||
        !Number.isSafeInteger(payload.exp) ||
        payload.iat! > now ||
        payload.exp! <= now ||
        payload.exp! - payload.iat! > 300 ||
        payload.exp! <= payload.iat!
      )
        throw Error("名片声明无效");
      const displayName = string(payload.name, 128);
      let avatarUrl: string | null = null;
      if (payload.picture !== null) {
        const url = new URL(string(payload.picture, 2048));
        if (url.protocol !== "https:") throw Error("头像协议无效");
        avatarUrl = url.toString();
      }
      return { displayName, avatarUrl, region: actor.region };
    } catch {
      throw new ProviderShareError("PROVIDER_SHARE_IDENTITY_INVALID");
    }
  }
  /** 验签允许异步；调用者必须在执行返回闭包前重新认证同一账户/设备/session。 */
  async prepare(
    method: string,
    pathname: string,
    body: unknown,
    actor: CloudPrincipal,
    presence: (device: ShareDevice) => { online: boolean; capable: boolean },
  ): Promise<() => unknown> {
    this.assertReady();
    const route = pathname.slice(PROVIDER_SHARE_PATH.length);
    this.limit(actor);
    let person: SharePerson | undefined;
    if (method === "POST" && route === "/links") {
      const input = fields(body, [
        "providerId",
        "providerLabel",
        "deviceName",
        "identityCard",
      ]);
      const provider = string(input.providerId);
      person = await this.verify(
        input.identityCard,
        "share-link",
        invitationDigest(actor.deviceId + ":" + provider),
        actor,
      );
    } else if (method === "POST" && route === "/requests") {
      const input = fields(body, ["invitation", "identityCard"]);
      if (
        typeof input.invitation !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(input.invitation)
      )
        throw new ProviderShareError("NOT_FOUND");
      person = await this.verify(
        input.identityCard,
        "share-request",
        invitationDigest(input.invitation),
        actor,
      );
    }
    return () => {
      this.assertReady();
      return this.store.execute(method, route, body, actor, person, presence);
    };
  }
  close(): void {
    this.store.close();
    this.rates.clear();
  }
}
