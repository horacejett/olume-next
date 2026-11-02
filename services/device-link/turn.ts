import { createHmac } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  parseDesktopIceConfig,
  type DesktopIceServer,
} from "../../packages/device-link/src/remoteDesktopIceConfig.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";
import { ownerKey } from "./directory.ts";
import { record } from "./protocol.ts";

export interface TurnConfiguration {
  enabled: boolean;
  urls?: readonly string[];
  sharedSecret?: string;
  ttlSeconds?: number;
}
interface EnabledTurnConfiguration extends TurnConfiguration {
  enabled: true;
  urls: string[];
  sharedSecret: string;
  ttlSeconds: number;
}
export interface TurnIceConfiguration {
  iceServers: DesktopIceServer[];
  expiresAt: string | null;
}

function parseConfiguration(
  value: unknown,
): EnabledTurnConfiguration | undefined {
  if (value === undefined) return undefined;
  if (!record(value) || typeof value.enabled !== "boolean") {
    throw new Error("TURN_CONFIG_INVALID");
  }
  if (!value.enabled) return undefined;
  const ttlSeconds = value.ttlSeconds ?? 600;
  if (
    typeof value.sharedSecret !== "string" ||
    !/^[A-Za-z0-9+/_=-]{32,256}$/.test(value.sharedSecret) ||
    typeof ttlSeconds !== "number" ||
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 300 ||
    ttlSeconds > 3600
  ) {
    throw new Error("TURN_CONFIG_INVALID");
  }
  try {
    // 复用固定 v121 消费者的 URL/数量约束，避免服务端发出客户端无法接受的配置。
    const [server] = parseDesktopIceConfig(
      {
        iceServers: [
          { urls: value.urls, username: "validate", credential: "validate" },
        ],
        expiresAt: new Date(600_000).toISOString(),
      },
      0,
    );
    return {
      enabled: true,
      urls: server.urls,
      sharedSecret: value.sharedSecret,
      ttlSeconds,
    };
  } catch {
    throw new Error("TURN_CONFIG_INVALID");
  }
}

/** 宿主传入仓库外的绝对路径；只读启动配置，错误不泄露文件内容或路径。 */
export function readTurnConfiguration(
  filename?: string,
): TurnConfiguration | undefined {
  if (filename === undefined) return undefined;
  let value: unknown;
  try {
    if (!path.isAbsolute(filename)) throw new Error();
    const stat = statSync(filename);
    if (!stat.isFile() || stat.size > 16 * 1024) throw new Error();
    value = JSON.parse(readFileSync(filename, "utf8"));
  } catch {
    throw new Error("TURN_CONFIG_UNREADABLE");
  }
  return parseConfiguration(value);
}

/** 只接受 CloudAuthenticate 刚验证过的身份；不缓存凭据，不控制已有 coturn 会话。 */
export function createTurnCredentialIssuer(configuration?: unknown) {
  const config = parseConfiguration(configuration);
  return (
    principal: CloudPrincipal,
    now = Date.now(),
  ): TurnIceConfiguration => {
    const empty: TurnIceConfiguration = { iceServers: [], expiresAt: null };
    if (!config) return empty;
    const expires = Math.floor(
      Math.min(now + config.ttlSeconds * 1000, principal.expiresAt) / 1000,
    );
    // 给客户端两分钟校验门槛及短暂预取留余量；绝不通过延长账户寿命来满足门槛。
    if (!Number.isFinite(expires) || expires * 1000 <= now + 180_000)
      return empty;
    const ownerPseudonym = createHmac("sha256", config.sharedSecret)
      .update("olume-turn-owner\0" + ownerKey(principal))
      .digest("hex");
    const username = `${expires}:${ownerPseudonym}`;
    // coturn README.turnserver 的 TURN REST API：Base64(HMAC-SHA1(secret, username))。
    const credential = createHmac("sha1", config.sharedSecret)
      .update(username)
      .digest("base64");
    return {
      iceServers: [{ urls: [...config.urls], username, credential }],
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  };
}
