import { z } from "zod";
import { ServiceError } from "./contracts.ts";
import {
  boundedImageResponse,
  GEMINI_IMAGE_RATIOS,
  GEMINI_IMAGE_RESOLUTIONS,
  IMAGE_MIME_TYPES,
  MAX_EDIT_BYTES,
  MAX_GENERATE_BYTES,
  MAX_IMAGES,
  type GatewayImageRequest,
} from "./gateway-images.ts";

const geminiImageFields = new Set(["model", "prompt", "size", "aspect_ratio", "resolution", "n", "response_format", "quality"]);
const nativeImagePart = z.object({ mimeType: z.string(), data: z.string() });
const nativeResult = z.object({
  candidates: z.array(z.object({
    content: z.object({ parts: z.array(z.object({
      thought: z.boolean().optional(),
      inlineData: nativeImagePart.optional(),
    })) }).optional(),
  })).optional(),
});

function imageAspectRatio(size: unknown): string | undefined {
  if (size === undefined || size === "auto") return;
  const dimensions = typeof size === "string" ? /^([1-9]\d{0,4})x([1-9]\d{0,4})$/i.exec(size) : null;
  if (dimensions) {
    const [, width, height] = dimensions;
    const matched = GEMINI_IMAGE_RATIOS.find((ratio) => {
      const [x, y] = ratio.split(":").map(Number);
      return Number(width) * y! === Number(height) * x!;
    });
    if (matched) return matched;
  }
  throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
}

export async function buildGeminiImageRequest(input: GatewayImageRequest) {
  const { aspect_ratio: aspect, resolution, size, n, quality } = input.fields;
  const fromSize = imageAspectRatio(size);
  if (Object.keys(input.fields).some((field) => !geminiImageFields.has(field)) ||
      (n !== undefined && String(n) !== "1") || (quality !== undefined && quality !== "auto") ||
      (aspect !== undefined && (typeof aspect !== "string" || !GEMINI_IMAGE_RATIOS.includes(aspect))) ||
      (aspect !== undefined && fromSize !== undefined && aspect !== fromSize) ||
      (resolution !== undefined && (typeof resolution !== "string" || !GEMINI_IMAGE_RESOLUTIONS.includes(resolution)))) {
    throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
  }
  // Base64 膨胀后仍遵循客户端 Guide 的字节上限。
  const inlineBytes = input.files.reduce((total, file) => total + Math.ceil(file.size / 3) * 4, 0);
  if (inlineBytes > MAX_EDIT_BYTES) throw new ServiceError("BODY_TOO_LARGE", 413);
  const references = await Promise.all(input.files.map(async (file) => ({ inlineData: {
    mimeType: file.type,
    data: Buffer.from(await file.arrayBuffer()).toString("base64"),
  } })));
  const aspectRatio = aspect ?? fromSize;
  const imageConfig = aspectRatio || resolution ? { aspectRatio, imageSize: resolution } : undefined;
  const body = Buffer.from(JSON.stringify({
    contents: [{ role: "user", parts: [...references, { text: input.prompt }] }],
    generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig },
  }));
  if (body.length > (input.files.length ? MAX_EDIT_BYTES : MAX_GENERATE_BYTES))
    throw new ServiceError("BODY_TOO_LARGE", 413);
  // 保留目录授权使用的完整 ID 及其分段。RC21 从固定后缀前抽取原始模型名。
  return { path: `/v1beta/models/${input.model}:generateContent`, body, contentType: "application/json" };
}

export async function normalizeGeminiImageResponse(response: Response): Promise<Response> {
  let value: unknown;
  try {
    value = await new Response(await boundedImageResponse(response)).json();
  } catch {
    throw new ServiceError("IMAGE_UPSTREAM_RESPONSE_INVALID", 502);
  }
  const result = nativeResult.safeParse(value);
  const data: { b64_json: string }[] = [];
  for (const part of (result.success ? result.data.candidates?.[0]?.content?.parts : undefined) ?? []) {
    const image = part.inlineData;
    if (part.thought || !image || !IMAGE_MIME_TYPES.has(image.mimeType) ||
        image.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) continue;
    data.push({ b64_json: image.data });
    if (data.length === MAX_IMAGES) break;
  }
  if (data.length === 0) throw new ServiceError("IMAGE_UPSTREAM_RESPONSE_INVALID", 502);
  return Response.json({ data }, { status: response.status, headers: { "Cache-Control": "no-store" } });
}
