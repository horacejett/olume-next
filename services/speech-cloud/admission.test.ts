import { afterEach, describe, expect, it, vi } from "vitest";
import { once } from "node:events";
import { createSpeechCloud, SpeechError } from "./index.ts";
import {
  SpeechAdmissionGate,
  type SpeechAdmission,
  type SpeechReservationRequest,
  type SpeechSettlement,
} from "./admission.ts";
import { fixture, connect, refineBody, sessionBody } from "./fixture.ts";
import type { SpeechOptions } from "./config.ts";

function syntheticAdmission() {
  const requests: SpeechReservationRequest[] = [];
  const settlements: SpeechSettlement[] = [];
  const adapter: SpeechAdmission = {
    reserve: vi.fn(async (request) => {
      requests.push(request);
      return { expiresAt: request.expiresAt };
    }),
    check: vi.fn(async () => {}),
    settle: vi.fn(async (result) => {
      settlements.push(result);
    }),
  };
  return { adapter, requests, settlements };
}
const active: Array<Awaited<ReturnType<typeof fixture>>> = [];
async function start(
  admission?: SpeechAdmission,
  authorize?: SpeechOptions["authorize"],
) {
  const f = await fixture({}, false, false, admission, authorize);
  active.push(f);
  return f;
}
afterEach(async () => {
  await Promise.all(active.splice(0).map((f) => f.close()));
});

describe("给定独立名单准入", () => {
  it("名单适配器挂起也有时限，不把不确定准入视为允许", async () => {
    const f = await start(undefined, () => new Promise<boolean>(() => {}));
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(503);
    expect(f.socketCalls).toHaveLength(0);
  });
});

describe("给定外部额度预留与网关对账接口", () => {
  it("公共部署缺少账本适配器拒绝启动，loopback例外不能借flag扩大到远端", async () => {
    const f = await start();
    const config = {
      ...f.config,
      publicBaseUrl: "https://speech.example.invalid",
    };
    expect(() =>
      createSpeechCloud({
        config,
        authenticate: async () => {
          throw Error("不应调用");
        },
      }),
    ).toThrow("额度");
    const service = createSpeechCloud({
      config,
      authenticate: async () => {
        throw Error("不应调用");
      },
      admission: syntheticAdmission().adapter,
    });
    await service.close();
  });
  it("预留拒绝保持429账户语义且零供应商调用", async () => {
    const ledger = syntheticAdmission();
    ledger.adapter.reserve = vi.fn(async () => {
      throw new SpeechError(429, "RATE_LIMITED");
    });
    const f = await start(ledger.adapter);
    const response = await f.post("/api/voice/sessions", sessionBody);
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({
      error: { code: "RATE_LIMITED" },
    });
    expect(f.socketCalls).toHaveLength(0);
    expect(ledger.settlements).toHaveLength(0);
  });
  it("ASR的关联ID进入网关；取消、重复close、停机只结算一次", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    const session = await f.allocate();
    const client = await connect(session);
    const echoed = once(client, "message");
    client.send("synthetic");
    await echoed;
    expect(f.socketCalls[0]["x-olume-speech-operation-id"]).toBe(
      ledger.requests[0].operationId,
    );
    expect(JSON.stringify(ledger.requests)).not.toMatch(
      /synthetic-gateway-only|Bearer|"token"/,
    );
    client.close();
    await expect.poll(() => ledger.settlements.length).toBe(1);
    await f.service.close();
    expect(ledger.settlements).toHaveLength(1);
    expect(ledger.settlements[0]).toMatchObject({
      outcome: "cancelled",
      transport: { receivedBytes: 9, sentBytes: 9 },
    });
  });
  it("未消费票据过期也回收预留", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    await f.allocate();
    f.clock.value += 10001;
    await f.allocate();
    await expect.poll(() => ledger.settlements.length).toBe(1);
    expect(ledger.settlements[0].outcome).toBe("expired");
  });
  it("余额撤权检查会关闭正在使用的ASR", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    ledger.adapter.check = vi.fn(async () => {
      throw new SpeechError(429, "RATE_LIMITED");
    });
    expect((await closed)[0]).toBe(1008);
    await expect.poll(() => ledger.settlements.length).toBe(1);
  });
  it("额度复验挂起有界失败关闭，停机不无限等待", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    const socket = await connect(await f.allocate());
    const closed = once(socket, "close");
    ledger.adapter.check = vi.fn(() => new Promise<void>(() => {}));
    expect((await closed)[0]).toBe(1008);
    await f.service.close();
  });
  it("润色独立预留并关联真实网关请求；仅记录传输计数", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    const session = await f.allocate();
    const response = await f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      refineBody,
    );
    expect(response.status).toBe(200);
    await response.text();
    await expect.poll(() => ledger.settlements.length).toBe(1);
    const request = ledger.requests.find(
      (value) => value.operation === "refine",
    )!;
    expect(request).toMatchObject({
      model: "synthetic-refiner",
      maxOutputTokens: 1024,
      principal: { ownerId: "alice" },
    });
    expect(f.gatewayCalls[0].headers["x-olume-speech-operation-id"]).toBe(
      request.operationId,
    );
    expect(ledger.settlements[0]).toMatchObject({
      operationId: request.operationId,
      outcome: "completed",
    });
    expect(Object.keys(ledger.settlements[0].transport).sort()).toEqual([
      "elapsedMs",
      "receivedBytes",
      "sentBytes",
    ]);
  });
  it("结算失败可观测且阻止新预留，显式幂等重试后恢复", async () => {
    const ledger = syntheticAdmission();
    let failing = true;
    ledger.adapter.settle = vi.fn(async (result) => {
      if (failing) throw Error("synthetic-ledger-detail");
      ledger.settlements.push(result);
    });
    const f = await start(ledger.adapter);
    const socket = await connect(await f.allocate());
    socket.close();
    await expect
      .poll(() => f.service.admissionStatus()?.pendingSettlements)
      .toBe(0);
    await expect
      .poll(() => f.service.admissionStatus()?.unsettledOperationIds.length)
      .toBe(1);
    expect((await f.post("/api/voice/sessions", sessionBody)).status).toBe(503);
    failing = false;
    await f.service.retrySettlements();
    await f.allocate();
    expect(ledger.settlements).toHaveLength(1);
  });
  it("额度检查等待期间撤销名单，ASR不会在迟到检查后启动", async () => {
    const ledger = syntheticAdmission();
    let allowed = true;
    const f = await start(ledger.adapter, () => allowed);
    const session = await f.allocate();
    let release!: () => void;
    ledger.adapter.check = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const connecting = connect(session);
    await expect.poll(() => !!release).toBe(true);
    allowed = false;
    release();
    await expect(connecting).rejects.toThrow("403");
    expect(f.socketCalls).toHaveLength(0);
  });
  it("润色额度检查等待期间撤权不会进入供应商", async () => {
    const ledger = syntheticAdmission();
    let allowed = true;
    const f = await start(ledger.adapter, () => allowed);
    const session = await f.allocate();
    let release!: () => void;
    ledger.adapter.check = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const refining = f.post(
      `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
      refineBody,
    );
    await expect.poll(() => !!release).toBe(true);
    allowed = false;
    release();
    expect((await refining).status).toBe(403);
    expect(f.gatewayCalls).toHaveLength(0);
  });
  it("短期ASR授权按明确期限截止，不能等周期复验才停止", async () => {
    const ledger = syntheticAdmission();
    ledger.adapter.reserve = vi.fn(async (request) => ({
      expiresAt: Math.min(request.expiresAt, Date.now() + 120),
    }));
    const f = await start(ledger.adapter);
    const session = await f.allocate();
    const socket = await connect(session);
    expect((await once(socket, "close"))[0]).toBe(1008);
    await expect.poll(() => ledger.settlements.length).toBe(1);
    expect(ledger.settlements[0].outcome).toBe("expired");
  });
  it("短期润色授权到期中止上游并返回额度错误", async () => {
    const ledger = syntheticAdmission();
    ledger.adapter.reserve = vi.fn(async (request) => ({
      expiresAt:
        request.operation === "refine"
          ? Math.min(request.expiresAt, Date.now() + 60)
          : request.expiresAt,
    }));
    const f = await start(ledger.adapter);
    let closed = false;
    f.behavior.http = (request, response) => {
      request.resume();
      response.once("close", () => {
        closed = true;
      });
    };
    const session = await f.allocate();
    expect(
      (
        await f.post(
          `/api/voice/sessions/${session.sessionId}/refine?provider=auto`,
          refineBody,
        )
      ).status,
    ).toBe(429);
    await expect.poll(() => closed).toBe(true);
    await expect.poll(() => ledger.settlements.length).toBe(1);
    expect(ledger.settlements[0].outcome).toBe("expired");
  });
  it("upgrade等待期间停机，迟到额度检查不会打开供应商", async () => {
    const ledger = syntheticAdmission();
    const f = await start(ledger.adapter);
    const session = await f.allocate();
    let release!: () => void;
    ledger.adapter.check = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const connection = connect(session);
    const failure = expect(connection).rejects.toThrow();
    await expect.poll(() => !!release).toBe(true);
    const closing = f.service.close();
    release();
    await closing;
    await failure;
    expect(f.socketCalls).toHaveLength(0);
    expect(ledger.settlements).toHaveLength(1);
  });
  it("忽略取消的外部预留有数量上限，不能无限堆积等待", async () => {
    const f = await start();
    const ledger = syntheticAdmission();
    ledger.adapter.reserve = vi.fn(
      () => new Promise<{ expiresAt: number }>(() => {}),
    );
    const config = {
      ...f.config,
      limits: { ...f.config.limits, maxSessions: 1, gatewayTimeoutMs: 20 },
    };
    const gate = new SpeechAdmissionGate(config, ledger.adapter, Date.now);
    const input: SpeechReservationRequest = {
      operationId: "bounded-1",
      voiceSessionId: "bounded",
      principal: {
        ownerId: "alice",
        region: "cn",
        sessionId: "s",
        deviceId: "d",
        expiresAt: Date.now() + 60000,
      },
      operation: "asr",
      provider: "synthetic",
      model: "synthetic",
      expiresAt: Date.now() + 5000,
      maxRequestBytes: 100,
      maxResponseBytes: 100,
    };
    for (let i = 0; i < 2; i++)
      await expect(
        gate.reserve({ ...input, operationId: `bounded-${i}` }),
      ).rejects.toMatchObject({ code: "DEPENDENCY_TIMEOUT" });
    await expect(
      gate.reserve({ ...input, operationId: "bounded-overflow" }),
    ).rejects.toMatchObject({ code: "ADMISSION_BUSY" });
    expect(ledger.adapter.reserve).toHaveBeenCalledTimes(2);
    expect(gate.status().reservingOperations).toBe(2);
    await gate.close();
  });
  it("取消后迟到的授权仍被结算，不启动供应商", async () => {
    const f = await start();
    const ledger = syntheticAdmission();
    let resolveGrant!: (value: { expiresAt: number }) => void;
    ledger.adapter.reserve = vi.fn(
      () =>
        new Promise<{ expiresAt: number }>((resolve) => {
          resolveGrant = resolve;
        }),
    );
    const gate = new SpeechAdmissionGate(
      f.config,
      ledger.adapter,
      () => f.clock.value,
    );
    const controller = new AbortController();
    const request: SpeechReservationRequest = {
      operationId: "synthetic-late",
      voiceSessionId: "synthetic-session",
      principal: {
        ownerId: "alice",
        deviceId: "d",
        sessionId: "s",
        region: "cn",
        expiresAt: f.clock.value + 5000,
      },
      operation: "asr",
      provider: "synthetic",
      model: "synthetic",
      expiresAt: f.clock.value + 5000,
      maxRequestBytes: 100,
      maxResponseBytes: 100,
    };
    const reserved = gate.reserve(request, controller.signal);
    await expect.poll(() => !!resolveGrant).toBe(true);
    controller.abort();
    await expect(reserved).rejects.toThrow();
    await gate.close();
    resolveGrant({ expiresAt: request.expiresAt });
    await expect.poll(() => ledger.settlements.length).toBe(1);
    expect(ledger.settlements[0].outcome).toBe("cancelled");
    expect(f.socketCalls).toHaveLength(0);
  });
});
