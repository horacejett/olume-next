import { createHash } from "node:crypto";
import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  ApnsProvider,
  parsePushConfiguration,
  PushError,
  type PushConfiguration,
} from "./apns.ts";
import { deviceKey, ownerKey } from "./directory.ts";
import { parseNotifyPayload, notificationBody } from "./push-payload.ts";
import { PushStore, type PushIdentity } from "./push-store.ts";
import { record, text } from "./protocol.ts";

export interface DevicePushOptions {
  configuration?: PushConfiguration;
  storageKey?: Buffer;
  /** 根账户层检查活跃 session、issuer、owner、region、device；不得只信任注册记录。 */
  isSessionActive?: (identity: PushIdentity) => Promise<boolean>;
  /** 以下仅用于合成时钟/HTTP2 provider；网络覆盖只允许显式回环 HTTP。 */
  now?: () => number;
  testEndpoint?: string;
  timeoutMs?: number;
}
interface Dedupe {
  fingerprint: string;
  accepted: Set<string>;
  running: boolean;
  expiresAt: number;
}
export function createDevicePush(
  directory: string,
  options?: DevicePushOptions,
): DevicePush | undefined {
  const config = parsePushConfiguration(options?.configuration);
  if (!config) return undefined;
  if (
    !options?.storageKey ||
    options.storageKey.length !== 32 ||
    !options.isSessionActive
  )
    throw new Error("PUSH_ACCOUNT_ADAPTER_REQUIRED");
  return new DevicePush(directory, options, config);
}
class DevicePush {
  private readonly provider: ApnsProvider;
  private readonly store: PushStore;
  private readonly now: () => number;
  private readonly jobs = new Set<Promise<void>>();
  private readonly active = new Map<AbortController, string>();
  private readonly dedupe = new Map<string, Dedupe>();
  private readonly rates = new Map<string, { at: number; count: number }>();
  private stopped = false;
  constructor(
    directory: string,
    private readonly options: DevicePushOptions,
    config: PushConfiguration,
  ) {
    this.now = options.now ?? Date.now;
    this.store = new PushStore(directory, options.storageKey!);
    this.provider = new ApnsProvider(config.applications!, options);
  }
  private async valid(identity: PushIdentity): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return (
        !this.stopped &&
        (await Promise.race([
          this.options.isSessionActive!(identity),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(
              () => resolve(false),
              this.options.timeoutMs ?? 5000,
            );
          }),
        ]))
      );
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
  private cancelRemoved(ids: string[]): void {
    for (const [controller, id] of this.active)
      if (ids.includes(id)) controller.abort();
  }
  /** 仅由已完成账户级设备会话撤销的入口调用。 */
  revokeDevice(identity: PushIdentity, deviceId: string): void {
    this.cancelRemoved(this.store.removeDevice(identity, deviceId));
  }
  async register(principal: CloudPrincipal, input: unknown): Promise<void> {
    if (!record(input) || input.platform !== "ios" || input.provider !== "apns")
      throw new PushError("NOT_SUPPORTED");
    const token =
      typeof input.token === "string" ? input.token.trim().toLowerCase() : "";
    if (
      !/^[a-f0-9]{2,512}$/.test(token) ||
      token.length % 2 ||
      (input.appVariant !== "cn" && input.appVariant !== "global") ||
      (input.apnsEnv !== "prod" && input.apnsEnv !== "sandbox") ||
      (input.preview !== undefined && typeof input.preview !== "boolean")
    )
      throw new PushError("BAD_REQUEST");
    const application = this.provider.application(
      input.appVariant,
      input.apnsEnv,
    );
    if (!application) throw new PushError("NOT_SUPPORTED");
    if (!(await this.valid(principal)) || this.stopped)
      throw new Error("UNAUTHORIZED");
    this.cancelRemoved(
      this.store.upsert({
        ownerId: principal.ownerId,
        region: principal.region,
        deviceId: principal.deviceId,
        sessionId: principal.sessionId,
        token,
        appVariant: application.appVariant,
        environment: application.environment,
        topic: application.topic,
        preview: input.preview !== false,
        registeredAt: this.now(),
      }),
    );
  }
  async unregister(principal: CloudPrincipal, input: unknown): Promise<void> {
    if (!record(input)) throw new PushError("BAD_REQUEST");
    const token =
      typeof input.token === "string"
        ? input.token.trim().toLowerCase()
        : undefined;
    if (
      input.token !== undefined &&
      (!token || !/^[a-f0-9]{2,512}$/.test(token) || token.length % 2)
    )
      throw new PushError("BAD_REQUEST");
    if (!(await this.valid(principal)) || this.stopped)
      throw new Error("UNAUTHORIZED");
    this.cancelRemoved(this.store.unregister(principal, token));
  }
  notify(
    principal: CloudPrincipal,
    id: string | undefined,
    input: unknown,
    senderCurrent: () => Promise<boolean>,
    failed: (code: "RATE_LIMITED" | "INTERNAL") => void,
  ): void {
    if (!text(id)) throw new PushError("BAD_REQUEST");
    const payload = parseNotifyPayload(input, principal);
    const key = JSON.stringify([ownerKey(principal), principal.deviceId, id]);
    const fingerprint = createHash("sha256")
      .update(JSON.stringify(payload))
      .digest("hex");
    const now = this.now();
    for (const [key, entry] of this.dedupe)
      if (!entry.running && entry.expiresAt <= now) this.dedupe.delete(key);
    for (const [key, entry] of this.rates)
      if (now - entry.at >= 60_000) this.rates.delete(key);
    const previous = this.dedupe.get(key);
    if (previous && previous.fingerprint !== fingerprint)
      throw new PushError("BAD_REQUEST");
    if (previous?.running) return;
    const owner = ownerKey(principal);
    const rate = this.rates.get(owner) ?? { at: now, count: 0 };
    if (
      this.stopped ||
      this.jobs.size >= 64 ||
      rate.count >= 20 ||
      (!this.rates.has(owner) && this.rates.size >= 1024) ||
      (!previous && this.dedupe.size >= 4096)
    )
      throw new PushError("RATE_LIMITED");
    rate.count++;
    this.rates.set(owner, rate);
    const entry = previous ?? {
      fingerprint,
      accepted: new Set<string>(),
      running: false,
      expiresAt: now + 5 * 60_000,
    };
    entry.running = true;
    this.dedupe.set(key, entry);
    const job = this.deliver(principal, payload, entry, senderCurrent)
      .catch((error) => {
        if (!this.stopped)
          failed(
            error instanceof PushError && error.code === "RATE_LIMITED"
              ? "RATE_LIMITED"
              : "INTERNAL",
          );
      })
      .finally(() => {
        entry.running = false;
        entry.expiresAt = this.now() + 5 * 60_000;
        this.jobs.delete(job);
      });
    this.jobs.add(job);
  }
  private async deliver(
    principal: PushIdentity,
    payload: ReturnType<typeof parseNotifyPayload>,
    entry: Dedupe,
    senderCurrent: () => Promise<boolean>,
  ): Promise<void> {
    let failure: PushError | undefined;
    for (const row of this.store.targets(principal, payload.targetDeviceId)) {
      if (this.stopped || !(await senderCurrent())) return;
      if (entry.accepted.has(deviceKey(row))) continue;
      if (!(await this.valid(row))) {
        this.cancelRemoved(this.store.remove(row.id));
        continue;
      }
      if (
        !this.store.has(row.id) ||
        this.provider.application(row.appVariant, row.environment)?.topic !==
          row.topic
      )
        continue;
      const controller = new AbortController();
      this.active.set(controller, row.id);
      try {
        const { body, collapseId } = notificationBody(
          payload,
          principal,
          row.preview,
        );
        const result = await this.provider.send({
          appVariant: row.appVariant,
          environment: row.environment,
          token: row.token,
          payload: body,
          collapseId,
          signal: controller.signal,
          authorize: async () =>
            (await senderCurrent()) &&
            (await this.valid(row)) &&
            !this.stopped &&
            this.store.has(row.id),
        });
        if (result.status === 200) entry.accepted.add(deviceKey(row));
        else {
          if (
            (result.status === 410 &&
              result.timestamp !== undefined &&
              result.timestamp >= row.registeredAt) ||
            (result.status === 400 && result.reason === "BadDeviceToken")
          )
            this.cancelRemoved(this.store.remove(row.id));
          failure = new PushError(
            result.status === 429 ? "RATE_LIMITED" : "INTERNAL",
          );
        }
      } catch (error) {
        failure =
          error instanceof PushError ? error : new PushError("INTERNAL");
      } finally {
        this.active.delete(controller);
      }
    }
    if (failure) throw failure;
  }
  async close(): Promise<void> {
    this.stopped = true;
    for (const controller of this.active.keys()) controller.abort();
    this.provider.close();
    await Promise.allSettled(this.jobs);
    this.dedupe.clear();
    this.rates.clear();
  }
}
