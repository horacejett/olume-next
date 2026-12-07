import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRuntimeHealth, type RuntimeHealthOptions } from "./runtime-health.ts";

const fake = vi.hoisted(() => ({
  histogram: {
    count: 0,
    percentile: vi.fn<(percentile: number) => number>(),
    reset: vi.fn<() => void>(),
    enable: vi.fn<() => void>(),
    disable: vi.fn<() => void>(),
  },
  now: vi.fn<() => number>(),
}));

vi.mock("node:perf_hooks", () => ({
  monitorEventLoopDelay: () => fake.histogram,
  performance: { now: fake.now },
}));
vi.mock("node:v8", () => ({
  getHeapStatistics: () => ({ heap_size_limit: 1000 }),
}));

describe("运行时本地健康诊断", () => {
  let memory: NodeJS.MemoryUsage;
  const disposers: (() => void)[] = [];

  function start(options: RuntimeHealthOptions) {
    const close = startRuntimeHealth(options);
    disposers.push(close);
    return close;
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
    vi.clearAllMocks();
    fake.now.mockImplementation(() => Date.now());
    fake.histogram.count = 0;
    fake.histogram.percentile.mockReturnValue(22_000_000);
    memory = { rss: 400, heapUsed: 200, heapTotal: 400, external: 100, arrayBuffers: 40 };
    vi.spyOn(process, "memoryUsage").mockImplementation(() => memory);
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("仅在显式启动后输出固定匿名字段，健康重复输出间隔五分钟", () => {
    const writeLog = vi.fn<(line: string) => void>();
    expect(vi.getTimerCount()).toBe(0);
    start({ role: "account", writeLog });
    expect(vi.getTimerCount()).toBe(1);
    expect(fake.histogram.enable).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(30_000);
    expect(JSON.parse(writeLog.mock.calls[0]![0])).toEqual({
      event: "olume_runtime_health",
      role: "account",
      severity: "normal",
      rssBytes: 400,
      heapUsedBytes: 200,
      heapTotalBytes: 400,
      externalBytes: 100,
      heapLimitBytes: 1000,
      eventLoopP99Ms: null,
    });
    vi.advanceTimersByTime(270_000);
    expect(writeLog).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30_000);
    expect(writeLog).toHaveBeenCalledTimes(2);
    expect(fake.histogram.reset).toHaveBeenCalledTimes(11);
  });

  it("RSS 达到预算阈值时立即示警，持续压力按固定频率输出", () => {
    const writeLog = vi.fn<(line: string) => void>();
    start({ role: "bot", rssBudgetBytes: 1000, writeLog });
    vi.advanceTimersByTime(30_000);
    memory.rss = 700;
    vi.advanceTimersByTime(30_000);
    expect(JSON.parse(writeLog.mock.calls[1]![0]).severity).toBe("elevated");
    vi.advanceTimersByTime(90_000);
    expect(writeLog).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_000);
    expect(writeLog).toHaveBeenCalledTimes(3);
    memory.rss = 850;
    vi.advanceTimersByTime(30_000);
    expect(JSON.parse(writeLog.mock.calls[3]![0]).severity).toBe("critical");
    vi.advanceTimersByTime(30_000);
    expect(writeLog).toHaveBeenCalledTimes(4);
    vi.advanceTimersByTime(30_000);
    expect(writeLog).toHaveBeenCalledTimes(5);
  });

  it("独立识别 V8 堆压和事件循环延迟，关闭时释放采样器", () => {
    const writeLog = vi.fn<(line: string) => void>();
    const stop = start({ role: "model", writeLog });
    memory.heapUsed = 850;
    vi.advanceTimersByTime(30_000);
    expect(JSON.parse(writeLog.mock.calls[0]![0]).severity).toBe("critical");
    memory.heapUsed = 200;
    fake.histogram.count = 20;
    fake.histogram.percentile.mockReturnValue(119_950_000);
    vi.advanceTimersByTime(30_000);
    expect(fake.histogram.percentile).toHaveBeenCalledWith(99);
    expect(JSON.parse(writeLog.mock.calls[1]![0])).toMatchObject({ severity: "elevated", eventLoopP99Ms: 120 });
    stop();
    stop();
    expect(fake.histogram.disable).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(600_000);
    expect(writeLog).toHaveBeenCalledTimes(2);
    expect(fake.histogram.reset).toHaveBeenCalledTimes(2);
  });

  it("拒绝无效配置，本地日志故障不会中断周期", () => {
    expect(() => start({ role: "account", rssBudgetBytes: 0 })).toThrow("RUNTIME_HEALTH_MEMORY_BUDGET_INVALID");
    expect(() => start({ role: "unapproved" as RuntimeHealthOptions["role"] })).toThrow("RUNTIME_HEALTH_ROLE_INVALID");
    const writeLog = vi.fn<(line: string) => void>(() => { throw new Error("test sink unavailable"); });
    start({ role: "account", writeLog });
    vi.advanceTimersByTime(330_000);
    expect(writeLog).toHaveBeenCalledTimes(2);
  });
});
