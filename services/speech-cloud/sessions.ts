import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import {
  asrProfiles,
  type AsrProviderId,
  type SpeechConfig,
  type SpeechOptions,
  SpeechError,
  requireSpeech,
} from "./config.ts";

import { withDeadline } from "./deadline.ts";

export interface VoiceSession {
  id: string;
  principal: CloudPrincipal;
  token: string;
  provider: AsrProviderId;
  refiner: boolean;
  ticketHash: string | null;
  ticketExpiresAt: number;
  expiresAt: number;
  refines: number;
  refining: boolean;
  cancel: Set<() => void>;
}
/** 录音与票据仅在内存；重启全部失效，客户端必须重新申请。 */
export class SpeechSessions {
  private readonly stopping = new AbortController();
  readonly records = new Map<string, VoiceSession>();
  private readonly rates = new Map<string, { count: number; until: number }>();
  constructor(
    readonly config: SpeechConfig,
    private readonly authenticate: CloudAuthenticate,
    private readonly now: () => number,
    private readonly authorizePrincipal?: SpeechOptions["authorize"],
  ) {}

  private async authenticatedPrincipal(
    token: string,
    signal: AbortSignal,
  ): Promise<CloudPrincipal> {
    let principal: CloudPrincipal;
    try {
      principal = await withDeadline(
        () => this.authenticate(token),
        this.config.limits.gatewayTimeoutMs,
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof SpeechError && error.code === "DEPENDENCY_TIMEOUT")
        throw error;
      throw new SpeechError(401, "UNAUTHORIZED");
    }
    requireSpeech(
      principal.region === this.config.region &&
        principal.expiresAt > this.now(),
      401,
      "UNAUTHORIZED",
    );
    return principal;
  }
  async identity(token: string, signal?: AbortSignal): Promise<CloudPrincipal> {
    const lifetime = signal
      ? AbortSignal.any([this.stopping.signal, signal])
      : this.stopping.signal;
    const principal = await this.authenticatedPrincipal(token, lifetime);
    if (!this.authorizePrincipal) return principal;
    let allowed: boolean;
    try {
      allowed = await withDeadline(
        () =>
          Promise.resolve(this.authorizePrincipal!(structuredClone(principal))),
        this.config.limits.gatewayTimeoutMs,
        lifetime,
      );
    } catch (error) {
      if (lifetime.aborted) throw lifetime.reason;
      if (error instanceof SpeechError) throw error;
      throw new SpeechError(503, "AUTHORIZATION_UNAVAILABLE");
    }
    requireSpeech(allowed === true, 403, "FORBIDDEN");
    // 准入可能异步等待；到期时间仍有效不代表账户会话尚未注销。
    const current = await this.authenticatedPrincipal(token, lifetime);
    requireSpeech(
      current.ownerId === principal.ownerId &&
        current.region === principal.region &&
        current.sessionId === principal.sessionId &&
        current.deviceId === principal.deviceId,
      401,
      "UNAUTHORIZED",
    );
    return current;
  }
  async allocate(
    input: Record<string, unknown>,
    token: string,
    signal?: AbortSignal,
  ) {
    requireSpeech(
      input.mode === "dictation" &&
        ["desktop", "mobile"].includes(String(input.client)) &&
        typeof input.language === "string" &&
        input.language.length > 0 &&
        input.language.length <= 64 &&
        typeof input.clientVersion === "string" &&
        input.clientVersion.length > 0 &&
        input.clientVersion.length <= 64,
    );
    requireSpeech(
      typeof input.asrProvider === "string" &&
        Object.hasOwn(asrProfiles, input.asrProvider),
    );
    requireSpeech(
      input.refinerProvider === undefined || input.refinerProvider === "auto",
    );
    const provider = input.asrProvider as AsrProviderId;
    requireSpeech(this.config.asr[provider], 503, "PROVIDER_UNAVAILABLE");
    const principal = await this.identity(token, signal);
    this.sweep();
    const account = `${principal.region}:${principal.ownerId}`;
    const count = [...this.records.values()].filter(
      (s) => s.principal.ownerId === principal.ownerId,
    ).length;
    const rate = this.rates.get(account) ?? {
      count: 0,
      until: this.now() + 60000,
    };
    requireSpeech(
      count < this.config.limits.maxSessionsPerAccount &&
        rate.count < this.config.limits.sessionsPerMinute,
      429,
      "RATE_LIMITED",
    );
    requireSpeech(
      this.records.size < this.config.limits.maxSessions &&
        (this.rates.has(account) ||
          this.rates.size < this.config.limits.maxSessions),
      503,
      "SERVICE_BUSY",
    );
    rate.count++;
    this.rates.set(account, rate);
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = Math.min(
      this.now() + this.config.limits.sessionTtlMs,
      principal.expiresAt,
    );
    const session: VoiceSession = {
      id: randomUUID(),
      principal,
      token,
      provider,
      refiner: input.refinerProvider === "auto" && !!this.config.refiner,
      ticketHash: digest(ticket),
      ticketExpiresAt: Math.min(
        expiresAt,
        this.now() + this.config.limits.ticketTtlMs,
      ),
      expiresAt,
      refines: 0,
      refining: false,
      cancel: new Set(),
    };
    this.records.set(session.id, session);
    const origin = this.config.publicBaseUrl.replace(/^http/, "ws");
    return {
      sessionId: session.id,
      ticket,
      expiresAt: new Date(session.ticketExpiresAt).toISOString(),
      asr: {
        provider,
        ...asrProfiles[provider],
        websocketUrl: `${origin}/api/voice/sessions/${session.id}/asr`,
      },
      refiner: {
        enabled: session.refiner,
        ...(session.refiner ? { provider: "auto" } : {}),
      },
    };
  }
  get(id: string): VoiceSession {
    const session = this.records.get(id);
    requireSpeech(
      session && session.expiresAt > this.now(),
      404,
      "SESSION_NOT_FOUND",
    );
    return session;
  }
  async authorize(
    session: VoiceSession,
    token = session.token,
    signal?: AbortSignal,
  ) {
    const principal = await this.identity(token, signal);
    const bound = session.principal;
    requireSpeech(
      principal.ownerId === bound.ownerId &&
        principal.sessionId === bound.sessionId &&
        principal.deviceId === bound.deviceId &&
        principal.region === bound.region,
      404,
      "SESSION_NOT_FOUND",
    );
    requireSpeech(
      this.records.get(session.id) === session &&
        session.expiresAt > this.now(),
      404,
      "SESSION_NOT_FOUND",
    );
  }
  async claim(
    id: string,
    ticket: string,
    signal?: AbortSignal,
  ): Promise<VoiceSession> {
    const session = this.get(id);
    requireSpeech(
      session.ticketHash !== null &&
        session.ticketExpiresAt > this.now() &&
        session.ticketHash === digest(ticket),
      401,
      "UNAUTHORIZED",
    );
    // 在第一个 await 前消费，阻止并发重放；失败重试按原消费者重新申请。
    session.ticketHash = null;
    await this.authorize(session, undefined, signal);
    return session;
  }
  remove(session: VoiceSession) {
    this.records.delete(session.id);
    for (const cancel of [...session.cancel]) cancel();
    session.cancel.clear();
    session.token = "";
    session.ticketHash = null;
  }
  sweep() {
    for (const session of this.records.values())
      if (session.expiresAt <= this.now()) this.remove(session);
    for (const [account, rate] of this.rates)
      if (rate.until <= this.now()) this.rates.delete(account);
  }
  close() {
    this.stopping.abort(new SpeechError(503, "SERVICE_UNAVAILABLE"));
    for (const session of this.records.values()) this.remove(session);
    this.rates.clear();
  }
}
function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
