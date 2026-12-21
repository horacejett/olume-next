const ACCESS_TOKEN_URL = "https://api.dingtalk.com/v1.0/oauth2/accessToken";
const OAPI_ACCESS_TOKEN_URL = "https://oapi.dingtalk.com/gettoken";
const OAPI_MEDIA_UPLOAD_URL = "https://oapi.dingtalk.com/media/upload";
const DOWNLOAD_URL =
  "https://api.dingtalk.com/v1.0/robot/messageFiles/download";
const DIRECT_SEND_URL =
  "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend";
const GROUP_SEND_URL = "https://api.dingtalk.com/v1.0/robot/groupMessages/send";
export const MAX_DINGTALK_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_DINGTALK_FILE_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_REDIRECTS = 3;
const HTTP_TIMEOUT_MS = 30_000;

export type DingTalkFetch = typeof fetch;

export type DingTalkMediaFetcher = (
  url: string,
  maxBytes: number,
) => Promise<{ buffer: Uint8Array; mimeType?: string }>;

interface AccessTokenCache {
  value: string;
  expiresAt: number;
}

export interface DingTalkOutboundTarget {
  kind: "direct" | "group";
  id: string;
  sessionWebhook: string | null;
  sessionWebhookExpiresAt: number | null;
}

export class DingTalkApiClient {
  private accessToken: AccessTokenCache | null = null;
  private oapiAccessToken: AccessTokenCache | null = null;
  private readonly activeRequests = new Set<AbortController>();
  private closed = false;

  constructor(
    private readonly appKey: string,
    private readonly appSecret: string,
    private readonly fetcher: DingTalkFetch = fetch,
  ) {}

  clearAccessToken(): void {
    this.accessToken = null;
    this.oapiAccessToken = null;
  }

  close(): void {
    this.closed = true;
    this.accessToken = null;
    this.oapiAccessToken = null;
    for (const controller of this.activeRequests) controller.abort();
    this.activeRequests.clear();
  }

  async validateCredentials(): Promise<void> {
    await this.getAccessToken();
  }

  async sendText(target: DingTalkOutboundTarget, text: string, assertCurrent?: () => void): Promise<void> {
    await this.sendReply(
      target,
      { msgtype: "text", text: { content: text } },
      "sampleText",
      { content: text },
      assertCurrent && (() => { assertCurrent(); return true; }),
    );
  }

  async sendMarkdown(
    target: DingTalkOutboundTarget,
    text: string,
    isCurrent: () => boolean,
  ): Promise<void> {
    const markdown = { title: "OLUME", text };
    await this.sendReply(
      target,
      { msgtype: "markdown", markdown },
      "sampleMarkdown",
      markdown,
      isCurrent,
    );
  }

  private async sendReply(
    target: DingTalkOutboundTarget,
    webhookBody: Record<string, unknown>,
    msgKey: "sampleText" | "sampleMarkdown",
    params: { content: string } | { title: string; text: string },
    isCurrent?: () => boolean,
  ): Promise<void> {
    if (isCurrent?.() === false) throw new Error("DINGTALK_SEND_STALE");
    if (target.sessionWebhook && this.isWebhookUsable(target)) {
      try {
        await this.postJson(target.sessionWebhook, webhookBody);
        return;
      } catch {
        // The proactive API is the durable fallback after a session webhook expires.
      }
    }

    if (isCurrent?.() === false) throw new Error("DINGTALK_SEND_STALE");
    const token = await this.getAccessToken();
    if (isCurrent?.() === false) throw new Error("DINGTALK_SEND_STALE");
    const recipient = target.kind === "group"
      ? { openConversationId: target.id }
      : { userIds: [target.id] };
    await this.postJson(
      target.kind === "group" ? GROUP_SEND_URL : DIRECT_SEND_URL,
      {
        robotCode: this.appKey,
        ...recipient,
        msgKey,
        msgParam: JSON.stringify(params),
      },
      token,
    );
  }

  async sendImage(
    target: DingTalkOutboundTarget,
    bytes: Uint8Array,
    filename?: string,
  ): Promise<void> {
    const mediaId = await this.uploadImage(bytes, filename);
    await this.sendUploadedImage(target, mediaId);
  }

  async uploadImage(bytes: Uint8Array, filename?: string): Promise<string> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DINGTALK_IMAGE_BYTES) {
      throw new Error("dingtalk outbound image has an invalid size");
    }
    const mimeType = detectImageMime(bytes);
    if (!mimeType) throw new Error("dingtalk outbound media is not an image");
    return this.uploadImageBytes(
      bytes,
      mimeType,
      filename || `image.${extensionForMime(mimeType)}`,
    );
  }

  async sendUploadedImage(
    target: DingTalkOutboundTarget,
    mediaId: string,
  ): Promise<void> {
    const token = await this.getAccessToken();
    const body =
      target.kind === "group"
        ? {
            robotCode: this.appKey,
            openConversationId: target.id,
            msgKey: "sampleImageMsg",
            msgParam: JSON.stringify({ photoURL: `@${mediaId}` }),
          }
        : {
            robotCode: this.appKey,
            userIds: [target.id],
            msgKey: "sampleImageMsg",
            msgParam: JSON.stringify({ photoURL: `@${mediaId}` }),
          };
    await this.postJson(
      target.kind === "group" ? GROUP_SEND_URL : DIRECT_SEND_URL,
      body,
      token,
    );
  }

  async uploadFile(
    file: Blob,
    filename: string,
    isCurrent: () => boolean,
  ): Promise<string> {
    if (file.size === 0 || file.size > MAX_DINGTALK_FILE_BYTES) {
      throw new Error("DINGTALK_FILE_SIZE_INVALID");
    }
    if (!isCurrent()) throw new Error("DINGTALK_SEND_STALE");
    const token = await this.getOapiAccessToken();
    if (!isCurrent()) throw new Error("DINGTALK_SEND_STALE");
    const url = new URL(OAPI_MEDIA_UPLOAD_URL);
    url.searchParams.set("access_token", token);
    url.searchParams.set("type", "file");
    const form = new FormData();
    form.append("media", file, filename);
    const payload = await this.requestJson(url, {
      method: "POST", redirect: "error", body: form,
    });
    const mediaId = stringField(payload, "media_id")?.trim();
    if (!mediaId || mediaId === "@") throw new Error("DINGTALK_FILE_UPLOAD_INVALID");
    return mediaId.startsWith("@") ? mediaId : `@${mediaId}`;
  }

  /**
   * 适配旧 OLume dingtalk-file-delivery.ts（26227bf6，Apache-2.0）的主动文件模板。
   * 使用现有目标/令牌边界；超时或无有效回执时不自动重发，避免重复交付。
   */
  async sendUploadedFile(
    target: DingTalkOutboundTarget,
    mediaId: string,
    filename: string,
    isCurrent: () => boolean,
  ): Promise<string> {
    if (!isCurrent()) throw new Error("DINGTALK_SEND_STALE");
    const token = await this.getAccessToken();
    if (!isCurrent()) throw new Error("DINGTALK_SEND_STALE");
    const result = await this.postJson(
      target.kind === "group" ? GROUP_SEND_URL : DIRECT_SEND_URL,
      {
        robotCode: this.appKey,
        ...(target.kind === "group"
          ? { openConversationId: target.id }
          : { userIds: [target.id] }),
        msgKey: "sampleFile",
        msgParam: JSON.stringify({
          mediaId, fileName: filename, fileType: filename.split(".").pop()?.toLowerCase(),
        }),
      },
      token,
    );
    for (const key of ["invalidStaffIdList", "flowControlledStaffIdList"]) {
      const rejected = result[key];
      if (rejected !== undefined && (!Array.isArray(rejected) || rejected.length > 0)) {
        throw new Error("DINGTALK_FILE_RECIPIENT_REJECTED");
      }
    }
    const receipt = stringField(result, "processQueryKey")?.trim();
    if (!receipt) throw new Error("DINGTALK_FILE_RECEIPT_MISSING");
    return receipt;
  }

  async downloadImage(
    downloadCode: string,
    guardedMediaFetcher?: DingTalkMediaFetcher,
  ): Promise<{ buffer: Uint8Array; mimeType: string }> {
    const normalizedDownloadUrl = await this.getDownloadUrl(downloadCode);
    if (guardedMediaFetcher) {
      let downloaded: Awaited<ReturnType<DingTalkMediaFetcher>>;
      try {
        downloaded = await guardedMediaFetcher(
          normalizedDownloadUrl,
          MAX_DINGTALK_IMAGE_BYTES,
        );
      } catch {
        // Signed media URLs may contain temporary credentials in their query.
        // Do not propagate host errors that could echo the full URL into logs.
        throw new Error("dingtalk guarded media download failed");
      }
      return validateDownloadedImage(downloaded.buffer);
    }
    const res = await this.fetchTrustedMedia(normalizedDownloadUrl);
    if (!res.ok)
      throw new Error(`dingtalk media download failed: HTTP ${res.status}`);
    const declaredLength = Number(res.headers.get("content-length") ?? 0);
    if (declaredLength > MAX_DINGTALK_IMAGE_BYTES) {
      throw new Error("dingtalk media exceeds the image size limit");
    }
    return validateDownloadedImage(
      await readBodyLimited(res, MAX_DINGTALK_IMAGE_BYTES),
    );
  }

  async downloadFile(
    downloadCode: string,
    maxBytes: number,
    guardedMediaFetcher?: DingTalkMediaFetcher,
    isCurrent?: () => boolean,
  ): Promise<Uint8Array> {
    const normalizedDownloadUrl = await this.getDownloadUrl(downloadCode, isCurrent);
    if (isCurrent?.() === false) throw new Error("DINGTALK_FILE_DOWNLOAD_STALE");
    let bytes: Uint8Array;
    if (guardedMediaFetcher) {
      try {
        bytes = (await guardedMediaFetcher(normalizedDownloadUrl, maxBytes)).buffer;
      } catch {
        throw new Error("dingtalk guarded media download failed");
      }
    } else {
      const res = await this.fetchTrustedMedia(normalizedDownloadUrl);
      if (!res.ok)
        throw new Error(`dingtalk media download failed: HTTP ${res.status}`);
      if (Number(res.headers.get("content-length") ?? 0) > maxBytes) {
        await res.body?.cancel();
        throw new Error("dingtalk media exceeds the file size limit");
      }
      bytes = await readBodyLimited(res, maxBytes);
    }
    if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) {
      throw new Error("dingtalk media has an invalid file size");
    }
    return bytes;
  }

  async downloadPdf(
    downloadCode: string,
    guardedMediaFetcher: DingTalkMediaFetcher,
    isCurrent: () => boolean,
  ): Promise<Uint8Array> {
    const url = new URL(await this.getDownloadUrl(downloadCode, isCurrent));
    if (!isAllowedMediaHost(url) || url.username || url.password || url.port) {
      throw new Error("DINGTALK_PDF_DOWNLOAD_URL_INVALID");
    }
    if (!isCurrent()) throw new Error("DINGTALK_PDF_DOWNLOAD_STALE");
    let buffer: Uint8Array;
    try {
      ({ buffer } = await guardedMediaFetcher(url.href, MAX_DINGTALK_FILE_BYTES));
    } catch {
      // The media URL is signed. Do not log errors that may include it.
      throw new Error("DINGTALK_PDF_DOWNLOAD_FAILED");
    }
    if (!isCurrent()) throw new Error("DINGTALK_PDF_DOWNLOAD_STALE");
    if (buffer.byteLength > MAX_DINGTALK_FILE_BYTES ||
        !/^%PDF-[12]\.\d/.test(String.fromCharCode(...buffer.subarray(0, 8)))) {
      throw new Error("DINGTALK_PDF_DOWNLOAD_INVALID");
    }
    return buffer;
  }

  private async getDownloadUrl(
    downloadCode: string,
    isCurrent?: () => boolean,
  ): Promise<string> {
    if (isCurrent?.() === false) throw new Error("DINGTALK_PDF_DOWNLOAD_STALE");
    const token = await this.getAccessToken();
    if (isCurrent?.() === false) throw new Error("DINGTALK_PDF_DOWNLOAD_STALE");
    const response = await this.postJson(
      DOWNLOAD_URL,
      { downloadCode, robotCode: this.appKey },
      token,
    );
    const downloadUrl = stringField(response, "downloadUrl");
    if (!downloadUrl)
      throw new Error("dingtalk media response missing downloadUrl");
    return normalizeMediaDownloadUrl(downloadUrl);
  }

  private async fetchTrustedMedia(downloadUrl: string): Promise<Response> {
    let currentUrl = new URL(downloadUrl);
    for (let redirects = 0; redirects <= MAX_MEDIA_REDIRECTS; redirects += 1) {
      if (!isAllowedMediaHost(currentUrl)) {
        throw new Error("dingtalk media response returned an untrusted URL");
      }
      const response = await this.fetchWithTimeout(currentUrl, {
        redirect: "manual",
      });
      if (!isRedirectResponse(response)) return response;
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) {
        throw new Error("dingtalk media redirect is missing a location");
      }
      if (redirects === MAX_MEDIA_REDIRECTS) {
        throw new Error("dingtalk media response has too many redirects");
      }
      currentUrl = new URL(location, currentUrl);
    }
    throw new Error("dingtalk media response has too many redirects");
  }

  private isWebhookUsable(target: DingTalkOutboundTarget): boolean {
    if (!target.sessionWebhook) return false;
    let url: URL;
    try {
      url = new URL(target.sessionWebhook);
    } catch {
      return false;
    }
    if (
      url.protocol !== "https:" ||
      (url.hostname !== "api.dingtalk.com" &&
        url.hostname !== "oapi.dingtalk.com")
    )
      return false;
    return (
      target.sessionWebhookExpiresAt === null ||
      target.sessionWebhookExpiresAt > Date.now()
    );
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.accessToken.expiresAt - 60_000 > Date.now()) {
      return this.accessToken.value;
    }
    const body = await this.postJson(ACCESS_TOKEN_URL, {
      appKey: this.appKey,
      appSecret: this.appSecret,
    });
    const value = stringField(body, "accessToken");
    if (!value) throw new Error("dingtalk access token response is invalid");
    const expiresIn = numberField(body, "expireIn") ?? 7_200;
    this.accessToken = {
      value,
      expiresAt: Date.now() + Math.max(60, expiresIn) * 1_000,
    };
    return value;
  }

  private async getOapiAccessToken(): Promise<string> {
    if (
      this.oapiAccessToken &&
      this.oapiAccessToken.expiresAt - 60_000 > Date.now()
    ) {
      return this.oapiAccessToken.value;
    }
    const url = new URL(OAPI_ACCESS_TOKEN_URL);
    url.searchParams.set("appkey", this.appKey);
    url.searchParams.set("appsecret", this.appSecret);
    const payload = await this.requestJson(url, {
      method: "GET",
      redirect: "error",
    });
    const value = stringField(payload, "access_token");
    const errorCode = numberField(payload, "errcode");
    if (!value || (errorCode !== null && errorCode !== 0)) {
      throw new Error("dingtalk OAPI access token response is invalid");
    }
    const expiresIn = numberField(payload, "expires_in") ?? 7_200;
    this.oapiAccessToken = {
      value,
      expiresAt: Date.now() + Math.max(60, expiresIn) * 1_000,
    };
    return value;
  }

  private async uploadImageBytes(
    bytes: Uint8Array,
    mimeType: string,
    filename: string,
  ): Promise<string> {
    const token = await this.getOapiAccessToken();
    const url = new URL(OAPI_MEDIA_UPLOAD_URL);
    url.searchParams.set("access_token", token);
    url.searchParams.set("type", "image");
    const form = new FormData();
    // Buffer.slice() keeps sharing its pooled backing store. Copy the visible
    // view so multipart uploads cannot include bytes outside byteOffset/length.
    const arrayBuffer = new Uint8Array(bytes).buffer;
    form.append("media", new Blob([arrayBuffer], { type: mimeType }), filename);
    const payload = await this.requestJson(url, {
      method: "POST",
      redirect: "error",
      body: form,
    });
    const errorCode = numberField(payload, "errcode");
    const rawMediaId = stringField(payload, "media_id");
    if (!rawMediaId || (errorCode !== null && errorCode !== 0)) {
      throw new Error("dingtalk media upload response is invalid");
    }
    return rawMediaId.startsWith("@") ? rawMediaId.slice(1) : rawMediaId;
  }

  private async postJson(
    url: string,
    body: Record<string, unknown>,
    accessToken?: string,
  ): Promise<Record<string, unknown>> {
    return this.requestJson(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(accessToken ? { "x-acs-dingtalk-access-token": accessToken } : {}),
      },
      body: JSON.stringify(body),
    });
  }

  private requestJson(
    input: Parameters<DingTalkFetch>[0],
    init: RequestInit,
  ): Promise<Record<string, unknown>> {
    return this.request(input, init, async (res) => {
      const payload: unknown = await res.json().catch(() => null);
      // 拒绝后只让下一次显式操作刷新令牌；不自动重放本次上传/发送。
      if (!res.ok) {
        if (res.status === 401) this.clearAccessToken();
        throw new Error(`dingtalk API request failed: HTTP ${res.status}`);
      }
      if (!isRecord(payload)) throw new Error("dingtalk API response is invalid");
      const code = payload.code;
      const legacyCode = payload.errcode;
      if (
        (typeof code === "string" && code && code !== "0") ||
        (typeof code === "number" && code !== 0) ||
        (typeof legacyCode === "string" && legacyCode && legacyCode !== "0") ||
        (typeof legacyCode === "number" && legacyCode !== 0)
      ) {
        this.clearAccessToken();
        throw new Error("dingtalk API request returned an error");
      }
      return payload;
    });
  }

  private fetchWithTimeout(
    input: Parameters<DingTalkFetch>[0],
    init: Parameters<DingTalkFetch>[1],
  ): Promise<Response> {
    return this.request(input, init, async (res) => res);
  }

  /** JSON 正文也在请求期限内；收到 HTTP headers 不代表上传或发送已得到回执。 */
  private async request<T>(
    input: Parameters<DingTalkFetch>[0],
    init: Parameters<DingTalkFetch>[1],
    consume: (res: Response) => Promise<T>,
  ): Promise<T> {
    if (this.closed) throw new Error("dingtalk API client is closed");
    const controller = new AbortController();
    this.activeRequests.add(controller);
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    let onAbort!: () => void;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error("DINGTALK_REQUEST_ABORTED"));
      controller.signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const operation = this.fetcher(input, { ...init, signal: controller.signal })
        .catch(() => { throw new Error("DINGTALK_NETWORK_FAILED"); })
        .then((res) => {
          if (controller.signal.aborted) throw new Error("DINGTALK_REQUEST_ABORTED");
          return consume(res);
        });
      return await Promise.race([operation, aborted]);
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", onAbort);
      this.activeRequests.delete(controller);
    }
  }
}

function isAllowedMediaHost(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  return isKnownDingTalkMediaHostname(url.hostname);
}

function isKnownDingTalkMediaHostname(value: string): boolean {
  const hostname = value.toLowerCase();
  return (
    hostname === "dingtalk.com" ||
    hostname.endsWith(".dingtalk.com") ||
    hostname === "aliyuncs.com" ||
    hostname.endsWith(".aliyuncs.com") ||
    hostname === "alicdn.com" ||
    hostname.endsWith(".alicdn.com")
  );
}

function normalizeMediaDownloadUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol === "http:" && isKnownDingTalkMediaHostname(url.hostname)) {
    url.protocol = "https:";
  }
  return url.toString();
}

function validateDownloadedImage(bytes: Uint8Array): {
  buffer: Uint8Array;
  mimeType: string;
} {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_DINGTALK_IMAGE_BYTES) {
    throw new Error("dingtalk media has an invalid image size");
  }
  const mimeType = detectImageMime(bytes);
  if (!mimeType) throw new Error("dingtalk media is not an image");
  return { buffer: bytes, mimeType };
}

function isRedirectResponse(response: Response): boolean {
  return [301, 302, 303, 307, 308].includes(response.status);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringField(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null;
  return typeof value[key] === "string" && value[key] ? value[key] : null;
}

function numberField(value: unknown, key: string): number | null {
  if (!isRecord(value)) return null;
  return typeof value[key] === "number" && Number.isFinite(value[key])
    ? value[key]
    : null;
}

async function readBodyLimited(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("dingtalk media exceeds the image size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function detectImageMime(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 6 &&
    ["GIF87a", "GIF89a"].includes(String.fromCharCode(...bytes.slice(0, 6)))
  ) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function extensionForMime(mimeType: string): string {
  switch (mimeType) {
    case "image/jpeg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    default:
      return "png";
  }
}
