import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { getHeapStatistics } from "node:v8";

const roles = ["account", "bot", "model"] as const;
const sampleIntervalMs = 30_000;
const repeatAfterMs = { normal: 300_000, elevated: 120_000, critical: 60_000 };

export interface RuntimeHealthOptions {
  role: (typeof roles)[number];
  /** 由固定部署配置传入；只用于提示内存压力。 */
  rssBudgetBytes?: number;
  writeLog?: (line: string) => void;
}

/** 显式启用低频本地日志。不参与进程探活或网络请求。 */
export function startRuntimeHealth({
  role,
  rssBudgetBytes,
  writeLog = (line) => console.info(line),
}: RuntimeHealthOptions): () => void {
  if (!roles.includes(role)) throw new TypeError("RUNTIME_HEALTH_ROLE_INVALID");
  if (rssBudgetBytes !== undefined && (!Number.isSafeInteger(rssBudgetBytes) || rssBudgetBytes <= 0)) {
    throw new TypeError("RUNTIME_HEALTH_MEMORY_BUDGET_INVALID");
  }

  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  let lastLevel: keyof typeof repeatAfterMs | undefined;
  let lastLoggedAt = 0;
  let closed = false;

  const timer = setInterval(() => {
    const now = performance.now();
    const { rss, heapUsed, heapTotal, external } = process.memoryUsage();
    const { heap_size_limit: heapLimit } = getHeapStatistics();
    const p99 = delay.count > 0 ? delay.percentile(99) / 1_000_000 : null;
    delay.reset();
    const fraction = Math.max(heapUsed / heapLimit, rssBudgetBytes ? rss / rssBudgetBytes : 0);
    const lag = p99 ?? 0;
    let severity: keyof typeof repeatAfterMs = "normal";
    if (fraction >= 0.85 || lag >= 250) severity = "critical";
    else if (fraction >= 0.70 || lag >= 100) severity = "elevated";
    if (severity === lastLevel && now - lastLoggedAt < repeatAfterMs[severity]) return;

    lastLevel = severity;
    lastLoggedAt = now;
    try {
      writeLog(JSON.stringify({
        event: "olume_runtime_health",
        role,
        severity,
        rssBytes: rss,
        heapUsedBytes: heapUsed,
        heapTotalBytes: heapTotal,
        externalBytes: external,
        heapLimitBytes: heapLimit,
        eventLoopP99Ms: p99 === null ? null : Math.round(p99 * 10) / 10,
      }));
    } catch {
      // 本地诊断输出失败不能中断业务，下一周期仍按正常频率采样。
    }
  }, sampleIntervalMs);
  timer.unref();

  return () => {
    if (closed) return;
    closed = true;
    clearInterval(timer);
    delay.disable();
  };
}

/** 诊断不参与启动判断。部署显式开启后，按进程可见的内存约束提示。 */
export function startConfiguredRuntimeHealth(role: RuntimeHealthOptions["role"]): (() => void) | undefined {
  if (process.env.OLUME_RUNTIME_HEALTH !== "1") return;
  try {
    const limit = process.constrainedMemory();
    return startRuntimeHealth({ role, rssBudgetBytes: Number.isSafeInteger(limit) && limit > 0 ? limit : undefined });
  } catch {
    console.error("OLUME 运行健康诊断暂不可用。");
  }
}
