import { SpeechError } from "./config.ts";

/** 外部身份/准入调用必须有界；即使适配器忽略 signal，调用方也能及时失败关闭。 */
export async function withDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  external?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const cancel = () =>
    controller.abort(external?.reason ?? new SpeechError(499, "CANCELLED"));
  const timer = setTimeout(
    () => controller.abort(new SpeechError(503, "DEPENDENCY_TIMEOUT")),
    timeoutMs,
  );
  external?.addEventListener("abort", cancel, { once: true });
  if (external?.aborted) cancel();
  let rejectAbort: (() => void) | undefined;
  try {
    const aborted = new Promise<never>((_resolve, reject) => {
      rejectAbort = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", rejectAbort, { once: true });
      if (controller.signal.aborted) rejectAbort();
    });
    const result = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw controller.signal.reason;
      return run(controller.signal);
    });
    return await Promise.race([result, aborted]);
  } finally {
    clearTimeout(timer);
    external?.removeEventListener("abort", cancel);
    if (rejectAbort)
      controller.signal.removeEventListener("abort", rejectAbort);
  }
}
