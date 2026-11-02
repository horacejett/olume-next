import {
  createPrivateKey,
  randomUUID,
  sign,
  type KeyObject,
} from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { record } from "./protocol.ts";

export interface ApnsApplication {
  appVariant: "cn" | "global";
  environment: "prod" | "sandbox";
  topic: string;
  teamId: string;
  keyId: string;
  privateKey: string;
}
export interface PushConfiguration {
  enabled: boolean;
  applications?: ApnsApplication[];
}
export interface ApnsResult {
  status: number;
  reason?: string;
  timestamp?: number;
}
interface Connection {
  application: ApnsApplication;
  key: KeyObject;
  token?: string;
  issuedAt?: number;
  session?: ClientHttp2Session;
  blockedUntil?: number;
  blockedCode?: "RATE_LIMITED" | "INTERNAL";
}
export class PushError extends Error {
  constructor(
    readonly code:
      "BAD_REQUEST" | "RATE_LIMITED" | "INTERNAL" | "NOT_SUPPORTED",
  ) {
    super(code);
  }
}
export function parsePushConfiguration(
  value: unknown,
): PushConfiguration | undefined {
  if (value === undefined) return undefined;
  if (!record(value) || typeof value.enabled !== "boolean")
    throw new Error("PUSH_CONFIG_INVALID");
  if (!value.enabled) return undefined;
  if (
    !Array.isArray(value.applications) ||
    value.applications.length < 1 ||
    value.applications.length > 4
  )
    throw new Error("PUSH_CONFIG_INVALID");
  const seen = new Set<string>();
  const applications = value.applications.map(
    (item: unknown): ApnsApplication => {
      if (
        !record(item) ||
        (item.appVariant !== "cn" && item.appVariant !== "global") ||
        (item.environment !== "prod" && item.environment !== "sandbox") ||
        typeof item.topic !== "string" ||
        !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(item.topic) ||
        item.topic.length > 255 ||
        typeof item.teamId !== "string" ||
        !/^[A-Z0-9]{10}$/.test(item.teamId) ||
        typeof item.keyId !== "string" ||
        !/^[A-Z0-9]{10}$/.test(item.keyId) ||
        typeof item.privateKey !== "string" ||
        item.privateKey.length > 8192
      )
        throw new Error("PUSH_CONFIG_INVALID");
      const id = `${item.appVariant}/${item.environment}`;
      if (seen.has(id)) throw new Error("PUSH_CONFIG_INVALID");
      seen.add(id);
      try {
        const key = createPrivateKey(item.privateKey);
        if (
          key.asymmetricKeyType !== "ec" ||
          key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
        )
          throw new Error();
      } catch {
        throw new Error("PUSH_CONFIG_INVALID");
      }
      return {
        appVariant: item.appVariant,
        environment: item.environment,
        topic: item.topic,
        teamId: item.teamId,
        keyId: item.keyId,
        privateKey: item.privateKey,
      };
    },
  );
  return { enabled: true, applications };
}
/** 外部配置只读；异常不包含路径、P8 或完整响应。 */
export function readPushConfiguration(
  filename?: string,
): PushConfiguration | undefined {
  if (filename === undefined) return undefined;
  let input: unknown;
  try {
    if (!path.isAbsolute(filename)) throw new Error();
    const info = statSync(filename);
    if (!info.isFile() || info.size > 64 * 1024) throw new Error();
    input = JSON.parse(readFileSync(filename, "utf8"));
  } catch {
    throw new Error("PUSH_CONFIG_UNREADABLE");
  }
  return parsePushConfiguration(input);
}

/** 只负责 APNs HTTP/2；注册归属、隐私和重试决策留在账户适配。 */
export class ApnsProvider {
  private readonly connections = new Map<string, Connection>();
  private readonly controllers = new Set<AbortController>();
  private stopped = false;
  constructor(
    applications: ApnsApplication[],
    private readonly options: {
      now?: () => number;
      timeoutMs?: number;
      testEndpoint?: string;
    } = {},
  ) {
    if (options.testEndpoint) {
      const endpoint = new URL(options.testEndpoint);
      if (
        endpoint.protocol !== "http:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname) ||
        endpoint.pathname !== "/" ||
        endpoint.search ||
        endpoint.hash ||
        endpoint.username ||
        endpoint.password
      )
        throw new Error("PUSH_TEST_ENDPOINT_INVALID");
    }
    for (const application of applications)
      this.connections.set(
        `${application.appVariant}/${application.environment}`,
        { application, key: createPrivateKey(application.privateKey) },
      );
  }
  application(
    variant: string,
    environment: string,
  ): ApnsApplication | undefined {
    return this.connections.get(`${variant}/${environment}`)?.application;
  }
  private jwt(connection: Connection): string {
    const now = Math.floor((this.options.now ?? Date.now)() / 1000);
    if (
      !connection.token ||
      connection.issuedAt === undefined ||
      now - connection.issuedAt >= 45 * 60 ||
      now < connection.issuedAt
    ) {
      const header = Buffer.from(
        JSON.stringify({ alg: "ES256", kid: connection.application.keyId }),
      ).toString("base64url");
      const claims = Buffer.from(
        JSON.stringify({ iss: connection.application.teamId, iat: now }),
      ).toString("base64url");
      const unsigned = `${header}.${claims}`;
      connection.token = `${unsigned}.${sign("sha256", Buffer.from(unsigned), { key: connection.key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
      connection.issuedAt = now;
    }
    return connection.token;
  }
  private session(connection: Connection): ClientHttp2Session {
    if (
      connection.session &&
      !connection.session.closed &&
      !connection.session.destroyed
    )
      return connection.session;
    const endpoint =
      this.options.testEndpoint ??
      (connection.application.environment === "prod"
        ? "https://api.push.apple.com"
        : "https://api.sandbox.push.apple.com");
    const session = connect(endpoint, {
      minVersion: "TLSv1.2",
      rejectUnauthorized: true,
    });
    connection.session = session;
    session.on("error", () => session.destroy());
    session.on("goaway", () => {
      if (connection.session === session) connection.session = undefined;
      session.close();
    });
    return session;
  }
  async send(input: {
    appVariant: string;
    environment: string;
    token: string;
    payload: string;
    collapseId: string;
    signal: AbortSignal;
    authorize: () => Promise<boolean>;
  }): Promise<ApnsResult> {
    const connection = this.connections.get(
      `${input.appVariant}/${input.environment}`,
    );
    if (!connection) throw new PushError("NOT_SUPPORTED");
    if ((connection.blockedUntil ?? 0) > (this.options.now ?? Date.now)())
      throw new PushError(connection.blockedCode ?? "INTERNAL");
    if (this.stopped || this.controllers.size >= 16)
      throw new PushError("RATE_LIMITED");
    if (
      !/^[a-fA-F0-9]{2,512}$/.test(input.token) ||
      input.token.length % 2 ||
      Buffer.byteLength(input.payload) > 4096 ||
      Buffer.byteLength(input.collapseId) > 64
    )
      throw new PushError("BAD_REQUEST");
    const controller = new AbortController();
    this.controllers.add(controller);
    const cancel = () => controller.abort();
    input.signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(cancel, this.options.timeoutMs ?? 5000);
    let abortAuthorization: (() => void) | undefined;
    try {
      if (input.signal.aborted) throw new PushError("INTERNAL");
      const authorized = await Promise.race([
        Promise.resolve().then(input.authorize),
        new Promise<boolean>((resolve) => {
          abortAuthorization = () => resolve(false);
          controller.signal.addEventListener("abort", abortAuthorization, {
            once: true,
          });
        }),
      ]);
      if (
        input.signal.aborted ||
        !authorized ||
        controller.signal.aborted ||
        this.stopped
      )
        throw new PushError("INTERNAL");
      // 最后一次归属检查后同步创建请求，不把 token 放入异常/日志。
      const stream = this.session(connection).request({
        ":method": "POST",
        ":path": `/3/device/${input.token}`,
        authorization: `bearer ${this.jwt(connection)}`,
        "apns-topic": connection.application.topic,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": "0",
        "apns-collapse-id": input.collapseId,
        "apns-id": randomUUID(),
        "content-type": "application/json",
      });
      const result = await new Promise<ApnsResult>((resolve, reject) => {
        let status = 0;
        let bytes = 0;
        const chunks: Buffer[] = [];
        const abort = () => stream.destroy(new Error("PUSH_ABORTED"));
        controller.signal.addEventListener("abort", abort, { once: true });
        stream.on("response", (headers) => {
          status = Number(headers[":status"]);
        });
        stream.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 4096) abort();
          else chunks.push(chunk);
        });
        stream.on("error", () => reject(new PushError("INTERNAL")));
        stream.on("close", () => {
          controller.signal.removeEventListener("abort", abort);
          reject(new PushError("INTERNAL"));
        });
        stream.on("end", () => {
          if (!Number.isInteger(status) || status < 100) {
            reject(new PushError("INTERNAL"));
            return;
          }
          let body: unknown;
          try {
            body = chunks.length
              ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
              : {};
          } catch {
            reject(new PushError("INTERNAL"));
            return;
          }
          resolve({
            status,
            ...(record(body) &&
            typeof body.reason === "string" &&
            /^[A-Za-z]{1,64}$/.test(body.reason)
              ? { reason: body.reason }
              : {}),
            ...(record(body) &&
            typeof body.timestamp === "number" &&
            Number.isSafeInteger(body.timestamp) &&
            body.timestamp > 0
              ? { timestamp: body.timestamp }
              : {}),
          });
        });
        stream.end(input.payload);
      });
      // 不保留正文重试：按 Apple 建议暂缓新的请求，调用方收到明确失败。
      if (
        result.status >= 500 ||
        result.status === 403 ||
        result.status === 429
      ) {
        connection.blockedUntil =
          (this.options.now ?? Date.now)() +
          (result.status === 429 ? 60_000 : 15 * 60_000);
        connection.blockedCode =
          result.status === 429 ? "RATE_LIMITED" : "INTERNAL";
      }
      return result;
    } finally {
      clearTimeout(timer);
      input.signal.removeEventListener("abort", cancel);
      if (abortAuthorization)
        controller.signal.removeEventListener("abort", abortAuthorization);
      this.controllers.delete(controller);
    }
  }
  close(): void {
    this.stopped = true;
    for (const controller of this.controllers) controller.abort();
    for (const connection of this.connections.values()) {
      connection.session?.destroy();
      connection.token = undefined;
    }
  }
}
