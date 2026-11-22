import { ServiceError } from "./contracts.ts";
import { gatewayModelBasename, type GatewayImageModel } from "./gateway-model-catalog.ts";
import { readBoundedBody } from "./request-body.ts";

export const IMAGE_GENERATE_PATH = "/v1/images/generations";
export const IMAGE_EDIT_PATH = "/v1/images/edits";
export const MAX_EDIT_BYTES = 32 * 1024 * 1024;
export const MAX_GENERATE_BYTES = 128 * 1024;
const MAX_RESPONSE_BYTES = 48 * 1024 * 1024;
export const MAX_IMAGES = 4;
const MAX_PROMPT_LENGTH = 32_000;
export const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
export const GEMINI_IMAGE_RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
export const GEMINI_IMAGE_RESOLUTIONS = ["1K", "2K", "4K"];
const SCALAR_FIELDS = new Set([
  "model", "prompt", "n", "size", "quality", "style", "background",
  "output_format", "output_compression", "moderation", "input_fidelity", "response_format",
  "aspect_ratio", "resolution",
]);

export interface GatewayImageRequest {
  model: string;
  prompt: string;
  fields: Record<string, unknown>;
  files: File[];
  contentType: string;
  body: Buffer<ArrayBuffer>;
}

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

function readImageFields(entries: Record<string, unknown>) {
  if (
    typeof entries.model !== "string" || typeof entries.prompt !== "string" ||
    !Object.entries(entries).every(([field, value]) => isValidScalar(field, value))
  ) throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
  return { model: entries.model, prompt: entries.prompt, fields: entries };
}

function responseFormatForUpstream(model: string, requested: unknown): "b64_json" | undefined {
  const basename = gatewayModelBasename(model);
  // DALL·E 的默认 URL 无法通过现有 Guide 交付。GPT Image 原生返回 Base64，拒绝旧参数。
  if (/^dall[-_ ]?e[-_ ]?[23]$/i.test(basename)) return "b64_json";
  if (/^gpt[-_ ]?image(?:[-_.]|$)/i.test(basename)) return undefined;
  return requested === "b64_json" ? requested : undefined;
}

export async function readImageRequest(input: Request, edit: boolean): Promise<GatewayImageRequest> {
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
    const image = readImageFields(fields);
    const responseFormat = responseFormatForUpstream(image.model, fields.response_format);
    const body = responseFormat === fields.response_format
      ? Buffer.from(bytes)
      : Buffer.from(JSON.stringify({ ...fields, response_format: responseFormat }));
    if (body.length > MAX_GENERATE_BYTES) throw new ServiceError("BODY_TOO_LARGE", 413);
    return { ...image, files: [], contentType: "application/json", body };
  }

  // 每张参考图均须为传入文件。通常保留原 multipart 字节与 boundary，
  // 只有模型需要改变返回格式时才用同一组文件重组表单。
  let parts: FormData;
  try {
    parts = await new Response(Buffer.from(bytes), { headers: { "Content-Type": contentType } }).formData();
  } catch { throw new ServiceError("IMAGE_REQUEST_INVALID", 400); }
  const fields: Record<string, unknown> = Object.create(null);
  const files: File[] = [];
  let imageField: string | undefined;
  parts.forEach((value, field) => {
    if (field === "image" || field === "image[]") {
      imageField ??= field;
      if (field !== imageField || typeof value === "string" || value.size === 0 ||
          !IMAGE_MIME_TYPES.has(value.type) || files.length >= MAX_IMAGES)
        throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
      files.push(value);
    } else {
      if (field in fields || typeof value !== "string" || !isValidScalar(field, value))
        throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
      fields[field] = value;
    }
  });
  if (files.length === 0) throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
  const image = readImageFields(fields);
  const responseFormat = responseFormatForUpstream(image.model, fields.response_format);
  if (responseFormat !== fields.response_format) {
    if (responseFormat === "b64_json") parts.set("response_format", responseFormat);
    else parts.delete("response_format");
    const encoded = new Response(parts);
    const body = Buffer.from(await encoded.arrayBuffer());
    if (body.length > MAX_EDIT_BYTES) throw new ServiceError("BODY_TOO_LARGE", 413);
    return { ...image, files, contentType: encoded.headers.get("content-type")!, body };
  }
  return { ...image, files, contentType, body: Buffer.from(bytes) };
}

export function gatewayImageGuide(model: GatewayImageModel) {
  const gemini = model.imageProtocol === "gemini-generate-content";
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
      : gemini ? "描述要生成的图片，可按模型能力指定宽高比和分辨率。" : "描述要生成的图片。只有模型支持时才指定尺寸或质量。",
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
        ...(gemini ? {
          aspect_ratio: { type: "string", enum: GEMINI_IMAGE_RATIOS },
          resolution: { type: "string", enum: GEMINI_IMAGE_RESOLUTIONS },
        } : { quality: { type: "string" } }),
        n: { type: "integer", minimum: 1, maximum: gemini ? 1 : MAX_IMAGES },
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
    officialDocs: gemini ? "https://ai.google.dev/gemini-api/docs/image-generation" : "https://platform.openai.com/docs/guides/images",
  });
  return {
    modelId: gatewayModelBasename(model.id),
    guide: {
      schemaVersion: 1,
      guideId: "openai-images-v1",
      revision: gemini ? "olume-gemini-images-2026-11-23.1" : "olume-images-2026-11-22.2",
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
