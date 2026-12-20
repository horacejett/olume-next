// Copyright 2026 OOMOL. OpenConnector 1.12.1, src/providers/ima/runtime.ts.
// 保留原签名、文件类型映射。适配 ima-skills 1.1.10 的新增格式及校验，改为内存字节和固定域名传输。
// 许可见 licenses/open-connector-{LICENSE,APACHE-2.0,NOTICE}.txt。
import { createHash, createHmac } from 'node:crypto';
import { extname } from 'node:path';
import type { Row } from './provider-read.js';
import type { providerFetch } from './transport.js';

const imaUploadableTypesByExtension = {
  pdf: { mediaType: 1, contentType: "application/pdf" },
  doc: { mediaType: 3, contentType: "application/msword" },
  docx: {
    mediaType: 3,
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  },
  ppt: { mediaType: 4, contentType: "application/vnd.ms-powerpoint" },
  pptx: {
    mediaType: 4,
    contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  },
  xls: { mediaType: 5, contentType: "application/vnd.ms-excel" },
  xlsx: {
    mediaType: 5,
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  },
  csv: { mediaType: 5, contentType: "text/csv" },
  md: { mediaType: 7, contentType: "text/markdown" },
  markdown: { mediaType: 7, contentType: "text/markdown" },
  png: { mediaType: 9, contentType: "image/png" },
  jpg: { mediaType: 9, contentType: "image/jpeg" },
  jpeg: { mediaType: 9, contentType: "image/jpeg" },
  webp: { mediaType: 9, contentType: "image/webp" },
  txt: { mediaType: 13, contentType: "text/plain" },
  xmind: { mediaType: 14, contentType: "application/x-xmind" },
  mp3: { mediaType: 15, contentType: "audio/mpeg" },
  m4a: { mediaType: 15, contentType: "audio/x-m4a" },
  wav: { mediaType: 15, contentType: "audio/wav" },
  aac: { mediaType: 15, contentType: "audio/aac" },
};

function buildImaCosAuthorization(input: {
  secretId: string;
  secretKey: string;
  method: string;
  pathname: string;
  headers: Record<string, string>;
  startTime: string;
  expiredTime: string;
}): string {
  const keyTime = `${input.startTime};${input.expiredTime}`;
  const signKey = hmacSha1(input.secretKey, keyTime);
  const headerKeys = Object.keys(input.headers).sort();
  const httpHeaders = headerKeys
    .map((key) => `${key.toLowerCase()}=${encodeURIComponent(input.headers[key] ?? "")}`)
    .join("&");
  const httpString = `${input.method.toLowerCase()}\n${input.pathname}\n\n${httpHeaders}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1(httpString)}\n`;
  const signature = hmacSha1(signKey, stringToSign);
  const headerList = headerKeys.map((key) => key.toLowerCase()).join(";");

  return [
    "q-sign-algorithm=sha1",
    `q-ak=${input.secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    `q-header-list=${headerList}`,
    "q-url-param-list=",
    `q-signature=${signature}`,
  ].join("&");
}

function hmacSha1(key: string, value: string): string {
  return createHmac("sha1", key).update(value).digest("hex");
}

function sha1(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

const fileTypes = {
  ...imaUploadableTypesByExtension,
  html: { mediaType: 20, contentType: 'text/html' },
  epub: { mediaType: 21, contentType: 'application/epub+zip' },
};
const limitsMiB: Record<number, number> = { 5: 10, 7: 10, 13: 10, 14: 10, 20: 10, 9: 30, 21: 50 };
export const imaCosHostname = /^[a-z0-9-]+\.cos\.[a-z0-9-]+\.myqcloud\.com$/u;

export function imageType(bytes: Uint8Array) {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('hex');
  if (head.startsWith('89504e470d0a1a0a')) return 'image/png';
  if (head.startsWith('ffd8ff')) return 'image/jpeg';
  if (head.startsWith('52494646') && head.endsWith('57454250') && head.length === 24) return 'image/webp';
}

export function imaFileNameType(filename: string) {
  const fileExt = extname(filename).slice(1).toLowerCase();
  if (!Object.hasOwn(fileTypes, fileExt)) throw new Error('formatUnsupported');
  const { mediaType, contentType } = fileTypes[fileExt as keyof typeof fileTypes];
  return { fileExt, contentType, mediaType };
}

export function imaFileType(filename: string, bytes: Uint8Array) {
  const { fileExt, contentType, mediaType } = imaFileNameType(filename);
  if (bytes.byteLength > (limitsMiB[mediaType] ?? 200) * 1024 * 1024) throw new Error('uploadTooLarge');
  if (mediaType === 9 && imageType(bytes) !== contentType) throw new Error('formatUnsupported');
  return { fileExt, contentType, mediaType };
}

// 来自 create_media 的临时身份仅供本次 PUT，不传递 ima 的客户端 ID 或 API 密钥。
export async function uploadImaFileToCos(
  bytes: Uint8Array<ArrayBuffer>, contentType: string, credential: Row, fetchForOrigin: typeof providerFetch,
) {
  const field = (key: string) => {
    const value = credential[key];
    if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error('invalidResponse');
    return value;
  };
  const hostname = `${field('bucket_name')}.cos.${field('region')}.myqcloud.com`;
  const cosKey = field('cos_key');
  const start = Number(credential.start_time);
  const end = Number(credential.expired_time);
  if (!imaCosHostname.test(hostname)
    || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start <= 0 || end <= start
    || cosKey.includes('\\') || cosKey.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('invalidResponse');
  }
  const origin = 'https://' + hostname;
  const length = String(bytes.byteLength);
  const authorization = buildImaCosAuthorization({
    secretId: field('secret_id'),
    secretKey: field('secret_key'),
    method: 'PUT',
    pathname: '/' + cosKey,
    headers: { 'content-length': length, host: hostname },
    startTime: String(start), expiredTime: String(end),
  });
  const put = fetchForOrigin(origin, { write: true });
  const response = await put(origin + '/' + cosKey.split('/').map(encodeURIComponent).join('/'), {
    method: 'PUT', redirect: 'error', body: bytes,
    headers: {
      'content-type': contentType, 'content-length': length, authorization,
      'x-cos-security-token': field('token'), 'x-cos-forbid-overwrite': 'true',
    },
  });
  if (response.status === 409) throw new Error('documentExists');
  if (!response.ok) throw new Error('requestFailed');
  return cosKey;
}
