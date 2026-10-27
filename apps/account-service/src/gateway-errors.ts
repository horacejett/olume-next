import { z } from "zod";
import { ServiceError } from "./contracts.ts";

const errorSchema = z.object({
  error: z.object({ code: z.string().optional(), type: z.string().optional() }),
});

/** 错误正文只读有界片段和稳定代码，不采信 message 或供应商详情。 */
async function readErrorCode(response: Response): Promise<string | undefined> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  // 错误响应也可能一直不结束；最多等待一秒，随后按通用错误处理。
  const timer = setTimeout(() => {
    void reader.cancel().catch(() => undefined);
  }, 1000);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 16_384) return undefined;
      chunks.push(value);
    }
    const parsed = errorSchema.safeParse(
      JSON.parse(Buffer.concat(chunks).toString()),
    );
    if (!parsed.success) return undefined;
    return parsed.data.error.code ?? parsed.data.error.type;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** 网关鉴权失败不使用 OLUME 的 401，避免客户端误撤销仍有效的本地会话。 */
export async function gatewayFailure(
  response: Response,
  fallback: "GATEWAY_UNAVAILABLE" | "INFERENCE_FAILED" = "GATEWAY_UNAVAILABLE",
): Promise<ServiceError> {
  try {
    if (response.status === 401)
      return new ServiceError("GATEWAY_AUTH_EXPIRED", 502);
    if (response.status === 429) {
      const value = response.headers.get("retry-after")?.trim();
      const seconds = value && /^\d+$/.test(value) ? Number(value) : undefined;
      const retryAfter =
        seconds !== undefined && Number.isSafeInteger(seconds)
          ? seconds
          : undefined;
      return new ServiceError("RATE_LIMITED", 429, retryAfter);
    }
    if (
      fallback === "INFERENCE_FAILED" &&
      (response.status === 403 || response.status === 503)
    ) {
      const code = await readErrorCode(response);
      if (response.status === 403 && code === "insufficient_user_quota")
        return new ServiceError("INSUFFICIENT_QUOTA", 403);
      if (response.status === 503 && code === "model_not_found")
        return new ServiceError("MODEL_NOT_AVAILABLE", 503);
    }
    // New API 模型权限、IP、用户或分组禁用均可返回 403，不能仅凭状态猜测原因。
    if (response.status === 403)
      return new ServiceError("GATEWAY_ACCESS_DENIED", 403);
    const status =
      fallback === "INFERENCE_FAILED" &&
      response.status >= 400 && response.status < 600
        ? response.status
        : 502;
    return new ServiceError(fallback, status);
  } finally {
    await response.body?.cancel().catch(() => undefined);
  }
}
