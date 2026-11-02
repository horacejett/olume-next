import type { CloudPrincipal } from "../cloud-contract.ts";
import {
  type SpeechConfig,
  SpeechError,
  requireSpeech,
  isRecord,
} from "./config.ts";
import { withDeadline } from "./deadline.ts";

/** 额度账本须持久且原子预留；operationId 也是网关计量和幂等结算的关联键。 */
export interface SpeechReservationRequest {
  operationId: string;
  voiceSessionId: string;
  principal: CloudPrincipal;
  operation: "asr" | "refine";
  provider: string;
  model: string;
  expiresAt: number;
  maxRequestBytes: number;
  maxResponseBytes: number;
  maxOutputTokens?: number;
}
export interface SpeechReservation {
  expiresAt: number;
}
export type SpeechOutcome = "completed" | "cancelled" | "failed" | "expired";
export interface SpeechSettlement {
  operationId: string;
  outcome: SpeechOutcome;
  /** 只用于传输诊断，不能换算成供应商计费时长/token。真实用量必须由网关对账。 */
  transport: { receivedBytes: number; sentBytes: number; elapsedMs: number };
}
export interface SpeechAdmission {
  reserve(
    request: SpeechReservationRequest,
    signal: AbortSignal,
  ): Promise<SpeechReservation>;
  check(operationId: string, signal: AbortSignal): Promise<void>;
  /** 必须按 operationId 幂等；进程崩溃或调用失败时，账本仍须按预留期限回收并独立对账。 */
  settle(result: SpeechSettlement, signal: AbortSignal): Promise<void>;
}
export interface SpeechLease {
  operationId: string;
  expiresAt: number;
  startedAt: number;
  receivedBytes: number;
  sentBytes: number;
}

/** 只协调外部账本，不实现余额、套餐、单价或虚构实际 ASR 用量。 */
export class SpeechAdmissionGate {
  private readonly reserving = new Set<string>();
  private readonly active = new Map<string, SpeechLease>();
  private readonly settlements = new Map<string, SpeechSettlement>();
  private readonly pending = new Map<string, Promise<void>>();
  private closed = false;
  constructor(
    private readonly config: SpeechConfig,
    private readonly adapter: SpeechAdmission | undefined,
    private readonly now: () => number,
  ) {
    if (!adapter && !isSyntheticLoopback(config))
      throw Error("生产语音须注入持久额度预留与真实网关对账适配器");
  }
  async reserve(
    request: SpeechReservationRequest,
    signal?: AbortSignal,
  ): Promise<SpeechLease> {
    requireSpeech(
      !this.closed &&
        ![...this.settlements.keys()].some((id) => !this.pending.has(id)),
      503,
      "ADMISSION_UNAVAILABLE",
    );
    let lease: SpeechLease | undefined;
    try {
      return await withDeadline(
        async (deadline) => {
          requireSpeech(
            this.reserving.size + this.active.size + this.settlements.size <
              this.config.limits.maxSessions * 2,
            503,
            "ADMISSION_BUSY",
          );
          this.reserving.add(request.operationId);
          let granted: SpeechReservation;
          try {
            granted = this.adapter
              ? await this.adapter.reserve(structuredClone(request), deadline)
              : { expiresAt: request.expiresAt };
          } finally {
            this.reserving.delete(request.operationId);
          }
          lease = {
            operationId: request.operationId,
            expiresAt:
              isRecord(granted) && typeof granted.expiresAt === "number"
                ? granted.expiresAt
                : NaN,
            startedAt: this.now(),
            receivedBytes: 0,
            sentBytes: 0,
          };
          this.active.set(lease.operationId, lease);
          // 适配器可能忽略取消并迟到返回；仍回收预留，禁止把迟到授权交给传输层。
          if (deadline.aborted || this.closed) {
            this.finish(lease, "cancelled");
            throw new SpeechError(499, "CANCELLED");
          }
          requireSpeech(
            Number.isFinite(lease.expiresAt) &&
              lease.expiresAt > this.now() &&
              lease.expiresAt <= request.expiresAt,
            503,
            "INVALID_RESERVATION",
          );
          return lease;
        },
        this.config.limits.gatewayTimeoutMs,
        signal,
      );
    } catch (error) {
      if (lease) this.finish(lease, "failed");
      throw admissionError(error);
    }
  }
  async check(lease: SpeechLease, signal?: AbortSignal) {
    requireSpeech(
      this.active.get(lease.operationId) === lease &&
        lease.expiresAt > this.now(),
      429,
      "RATE_LIMITED",
    );
    if (!this.adapter) return;
    try {
      await withDeadline(
        (deadline) => this.adapter!.check(lease.operationId, deadline),
        this.config.limits.gatewayTimeoutMs,
        signal,
      );
    } catch (error) {
      throw admissionError(error);
    }
    requireSpeech(
      this.active.get(lease.operationId) === lease &&
        lease.expiresAt > this.now(),
      429,
      "RATE_LIMITED",
    );
  }
  finish(lease: SpeechLease, outcome: SpeechOutcome) {
    if (this.active.get(lease.operationId) !== lease) return;
    this.active.delete(lease.operationId);
    if (!this.adapter) return;
    const result: SpeechSettlement = {
      operationId: lease.operationId,
      outcome,
      transport: {
        receivedBytes: lease.receivedBytes,
        sentBytes: lease.sentBytes,
        elapsedMs: Math.max(0, this.now() - lease.startedAt),
      },
    };
    this.settlements.set(lease.operationId, result);
    void this.settle(result);
  }
  private settle(result: SpeechSettlement): Promise<void> {
    const existing = this.pending.get(result.operationId);
    if (existing) return existing;
    const task = withDeadline(
      (signal) => this.adapter!.settle(structuredClone(result), signal),
      this.config.limits.gatewayTimeoutMs,
    )
      .then(() => {
        this.settlements.delete(result.operationId);
      })
      .catch(() => {
        /* 保留失败项并拒绝新预留，等待显式重试；不声称已完成结算。 */
      })
      .finally(() => this.pending.delete(result.operationId));
    this.pending.set(result.operationId, task);
    return task;
  }
  async retrySettlements() {
    await Promise.all(
      [...this.settlements.values()].map((result) => this.settle(result)),
    );
  }
  status() {
    return {
      configured: !!this.adapter,
      reservingOperations: this.reserving.size,
      pendingSettlements: this.pending.size,
      unsettledOperationIds: [...this.settlements.keys()],
    };
  }
  async close() {
    this.closed = true;
    for (const lease of this.active.values()) this.finish(lease, "cancelled");
    await Promise.all([...this.pending.values()]);
  }
}
function admissionError(error: unknown) {
  if (error instanceof SpeechError) return error;
  return new SpeechError(503, "ADMISSION_UNAVAILABLE");
}
export function isSyntheticLoopback(config: SpeechConfig) {
  if (!config.allowLoopback) return false;
  const urls = [
    config.publicBaseUrl,
    ...Object.values(config.asr).map((route) => route.url),
    ...(config.refiner ? [config.refiner.url] : []),
  ];
  return urls.every((raw) =>
    ["127.0.0.1", "[::1]", "localhost"].includes(new URL(raw).hostname),
  );
}
