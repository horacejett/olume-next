import { ServiceError } from "./contracts.ts";
import { gatewayModelBasename, type GatewayImageModel } from "./gateway-model-catalog.ts";
import { readBoundedBody } from "./request-body.ts";

export const IMAGE_GENERATE_PATH = "/v1/images/generations";
export const IMAGE_EDIT_PATH = "/v1/images/edits";
const MAX_EDIT_BYTES = 32 * 1024 * 1024;
const MAX_GENERATE_BYTES = 128 * 1024;
const MAX_RESPONSE_BYTES = 48 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_PROMPT_LENGTH = 32_000;
const MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const SCALAR_FIELDS = new Set([
  "model", "prompt", "n", "size", "quality", "style", "background",
  "output_format", "output_compression", "moderation", "input_fidelity", "response_format",
]);

export function supportsGatewayImageEdit(model: GatewayImageModel): boolean {
  return model.modalities?.input.includes("image") === true;
}

function isValidScalar(field: string, value: unknown): boolean {
  if (!SCALAR_FIELDS.has(field)) return false;
  if (field === "prompt") return typeof value === "string" && value.length <= MAX_PROMPT_LENGTH && Boolean(value.trim());
  if (field === "model") return typeof value === "string" && value.length <= 256 && value === value.trim() && Boolean(value);
  if (field === "n") return (typeof value === "number" || typeof value === "string") && /^[1-4]$/.test(String(value));
  if (field === "response_format") return value === "b64_json";
  return (typeof value === "string" && value.length <= 64) ||
    (typeof value === "number" && Number.isFinite(value));
}

function readModelField(entries: Record<string, unknown>): string {
  if (
    typeof entries.model !== "string" || typeof entries.prompt !== "string" ||
    !Object.entries(entries).every(([field, value]) => isValidScalar(field, value))
  ) throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
  return entries.model;
}

export async function readImageRequest(input: Request, edit: boolean) {
  const contentType = input.headers.get("content-type") ?? "";
  const allowedType = edit
    ? /^multipart\/form-data\s*;\s*boundary=(?:"[a-zA-Z0-9'()+_,.\/:=? -]{1,70}"|[a-zA-Z0-9'()+_,.\/:=?-]{1,70})$/i
    : /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
  if (!allowedType.test(contentType)) throw new ServiceError("IMAGE_CONTENT_TYPE_UNSUPPORTED", 415);
  const bytes = await readBoundedBody(input, edit ? MAX_EDIT_BYTES : MAX_GENERATE_BYTES);
  if (!edit) {
    let value: unknown;
    try { value = JSON.parse(new TextDecoder().decode(bytes)); }
    catch { throw new ServiceError("IMAGE_REQUEST_INVALID", 400); }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
    const fields = value as Record<string, unknown>;
    const model = readModelField(fields);
    return { model, contentType: "application/json", body: Buffer.from(bytes) };
  }

  // 保留客户端的真实 multipart 字节和 boundary。解析一遍确认每张参考图都是传入文件，
  // 请求中不得指定下载 URL，模型与凭据始终由本账户的网关授权限定。
  let parts: FormData;
  try {
    parts = await new Response(Buffer.from(bytes), { headers: { "Content-Type": contentType } }).formData();
  } catch { throw new ServiceError("IMAGE_REQUEST_INVALID", 400); }
  const fields: Record<string, unknown> = Object.create(null);
  let images = 0;
  let imageField: string | undefined;
  parts.forEach((value, field) => {
    if (field === "image" || field === "image[]") {
      imageField ??= field;
      if (field !== imageField || typeof value === "string" || value.size === 0 ||
          !MIME_TYPES.has(value.type) || ++images > MAX_IMAGES)
        throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
    } else {
      if (field in fields || typeof value !== "string" || !isValidScalar(field, value))
        throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
      fields[field] = value;
    }
  });
  if (images === 0) throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
  const model = readModelField(fields);
  return { model, contentType, body: Buffer.from(bytes) };
}

export function gatewayImageGuide(model: GatewayImageModel) {
  const operation = (edit: boolean) => ({
    capability: edit ? "image.edit" : "image.generate",
    request: {
      method: "POST",
      path: "/gateway" + (edit ? IMAGE_EDIT_PATH : IMAGE_GENERATE_PATH),
      bodyModelPath: ["model"],
      bodyEncoding: edit ? "multipart" : "json",
      ...(edit ? {
        multipartFiles: [{ bodyField: "image", formField: "image[]", kind: "image", maxItems: MAX_IMAGES }],
      } : {}),
      timeoutMs: 180_000,
      maxRequestBytes: edit ? MAX_EDIT_BYTES : MAX_GENERATE_BYTES,
      maxResponseBytes: MAX_RESPONSE_BYTES,
    },
    response: { mode: "sync", media: [{ path: ["data", "*", "b64_json"], kind: "image", encoding: "base64" }] },
    instructions: edit
      ? "描述要修改的内容，并传入当前任务已授权的参考图片。"
      : "描述要生成的图片。只有模型支持时才指定尺寸或质量。",
    exampleBody: edit
      ? { prompt: "把背景改成浅灰色", image: "cindy-media://blobs/<hash>.png" }
      : { prompt: "在桌面上的一束蓝色风信子" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: edit ? ["prompt", "image"] : ["prompt"],
      properties: {
        prompt: { type: "string", minLength: 1, maxLength: MAX_PROMPT_LENGTH },
        size: { type: "string" },
        quality: { type: "string" },
        n: { type: "integer", minimum: 1, maximum: MAX_IMAGES },
        ...(/^dall[-_ ]?e/i.test(gatewayModelBasename(model.id)) ? { response_format: { const: "b64_json" } } : {}),
        ...(edit ? {
          image: {
            oneOf: [
              { type: "string", minLength: 1 },
              { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, maxItems: MAX_IMAGES },
            ],
          },
        } : {}),
      },
    },
    officialDocs: "https://platform.openai.com/docs/guides/images",
  });
  return {
    modelId: gatewayModelBasename(model.id),
    guide: {
      schemaVersion: 1,
      guideId: "openai-images-v1",
      revision: "olume-images-2026-11-22.1",
      connection: { providerId: "xd" },
      operations: [operation(false), ...(supportsGatewayImageEdit(model) ? [operation(true)] : [])],
    },
  };
}

export async function boundedImageResponse(response: Response): Promise<ReadableStream<Uint8Array> | null> {
  if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "") ||
      Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new ServiceError("IMAGE_UPSTREAM_RESPONSE_INVALID", 502);
  }
  let length = 0;
  return response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      length += chunk.byteLength;
      if (length > MAX_RESPONSE_BYTES) throw new ServiceError("IMAGE_UPSTREAM_RESPONSE_INVALID", 502);
      controller.enqueue(chunk);
    },
  })) ?? null;
}
