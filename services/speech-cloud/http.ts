import type { IncomingMessage, ServerResponse } from "node:http";
import { SpeechError, isRecord, requireSpeech } from "./config.ts";

export function bearer(request: IncomingMessage): string {
  const value = request.headers.authorization;
  requireSpeech(
    typeof value === "string" && /^Bearer [^\s]{1,16384}$/.test(value),
    401,
    "UNAUTHORIZED",
  );
  return value.slice(7);
}
export function json(response: ServerResponse, status: number, body: unknown) {
  if (response.destroyed || response.headersSent) return;
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}
export function fail(response: ServerResponse, error: unknown) {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const known =
    error instanceof SpeechError
      ? error
      : new SpeechError(502, "UPSTREAM_UNAVAILABLE");
  json(response, known.status, {
    error: { code: known.code, message: known.code },
  });
}
/** 有长度和读取时限；过大请求不继续收集，也不记录正文。 */
export async function readBody(
  request: IncomingMessage,
  maxBytes = 128 * 1024,
): Promise<Record<string, unknown>> {
  requireSpeech(!request.destroyed && !request.aborted, 499, "CANCELLED");
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(
      () => finish(new SpeechError(408, "REQUEST_TIMEOUT")),
      10000,
    );
    const cleanup = () => {
      clearTimeout(timer);
      request.off("data", data);
      request.off("end", end);
      request.off("error", error);
      request.off("aborted", aborted);
    };
    const finish = (failure?: Error) => {
      cleanup();
      if (failure) {
        request.once("error", () => {});
        request.resume();
        reject(failure);
      } else resolve(Buffer.concat(chunks));
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) finish(new SpeechError(413, "INVALID_PARAMS"));
      else chunks.push(chunk);
    };
    const end = () => finish();
    const error = () => finish(new SpeechError(400, "CANCELLED"));
    const aborted = error;
    request
      .on("data", data)
      .once("end", end)
      .once("error", error)
      .once("aborted", aborted);
  });
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new SpeechError(400, "INVALID_PARAMS");
  }
  requireSpeech(isRecord(value));
  return value;
}
export function validateMessages(
  value: unknown,
): asserts value is Array<{ role: string; content: string }> {
  requireSpeech(Array.isArray(value) && value.length === 2);
  for (const [index, message] of value.entries())
    requireSpeech(
      isRecord(message) &&
        message.role === (index === 0 ? "system" : "user") &&
        typeof message.content === "string",
    );
}
