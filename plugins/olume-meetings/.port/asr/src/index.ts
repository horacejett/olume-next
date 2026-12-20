// 独立 Worker 适配。音频路径只由同进程归档代码创建，不接受面板提供的文件路径。
import { extname } from 'node:path';
import type { TranscriptionConfig, Transcript } from '../../../.types/contracts.js';
import {
  accumulateAudioTranscript, meetingAudioParts, meetingMultipartUpload,
  MEETING_ARCHIVE_MIME, openMeetingAudioFile, type AudioMediaSource,
} from './audio-file-source.js';
import { doubaoFileOptions, transcribeMeetingFileWithDoubao } from './doubao-file-transcription.js';
import { resolveOpenAiTranscriptionsUrl } from './openai-transcription-url.js';
import { parseAudioTranscript } from './openai-response.js';
import { post } from './transport.js';

interface AudioRequest {
  path: string;
  name: string;
  config: TranscriptionConfig;
  secrets: Record<string, string | undefined>;
  signal: AbortSignal;
}

const errors = new Set([
  'CREDENTIALS_CHANGED', 'AUTH_REJECTED', 'TIMEOUT', 'AUDIO_FORMAT', 'AUDIO_PROVIDER_LIMIT',
  'PERMISSION_DENIED', 'RESPONSE_INVALID', 'UPSTREAM_UNAVAILABLE', 'INVALID_PARAMS', 'MEDIA_CHANGED',
]);

function endpoint(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash)
    throw new Error('INVALID_PARAMS');
  return resolveOpenAiTranscriptionsUrl(url.href);
}

// 0.0.64 的 secretBindings 在请求开始时注入。密钥和地址必须来自同一份凭据，
// 即便面板改写普通设置，也不能把已有密钥带到其它服务器或同域的其它路径。
function connection(value: string | undefined, requested: string) {
  if (!value) throw new Error('AUTH_REJECTED');
  try {
    const saved = JSON.parse(value);
    if (typeof saved?.endpoint !== 'string' || typeof saved.key !== 'string' ||
        !/^[!-~]+$/.test(saved.key)) throw new Error('AUTH_REJECTED');
    const url = endpoint(saved.endpoint);
    if (url !== endpoint(requested)) throw new Error('CREDENTIALS_CHANGED');
    return { url, authorization: 'Bearer ' + saved.key };
  } catch (error) {
    if (error instanceof Error && errors.has(error.message)) throw error;
    throw new Error('INVALID_PARAMS');
  }
}

async function readResult(response: Response) {
  if (response.status === 401 || response.status === 403) throw new Error('AUTH_REJECTED');
  if (response.status === 413) throw new Error('AUDIO_PROVIDER_LIMIT');
  if (!response.ok) throw new Error('UPSTREAM_UNAVAILABLE');
  try { return parseAudioTranscript(await response.text()); }
  catch { throw new Error('RESPONSE_INVALID'); }
}

// 迁移自 cf50aeaf05 的 GhostAudioTranscription.transcribeStream。替换宿主凭据和媒体槽，
// 保留分片、精确时间轴、原有供应商上限和按分片计算的超时。
async function fromFile({ path, name, config, secrets, signal }: AudioRequest) {
  signal.throwIfAborted();
  const suffix = extname(name).toLowerCase();
  const ext = ['.mpga', '.mpeg'].includes(suffix) ? '.mp3' : suffix;
  const mime = MEETING_ARCHIVE_MIME[ext];
  if (!mime) throw new Error('AUDIO_FORMAT');
  const current = () => !signal.aborted;
  const openMedia = () => openMeetingAudioFile(path, mime, ext, current, signal);
  const language = config.language || '';
  if (config.provider === 'doubao') return doubao({ config, secrets, signal }, openMedia);
  if (config.provider !== undefined || !['json', 'verbose_json'].includes(config.format) ||
      typeof config.model !== 'string' || !config.model.trim() || /[\r\n]/.test(config.model) ||
      !/^[a-zA-Z-]{0,32}$/.test(language)) throw new Error('INVALID_PARAMS');

  const { url, authorization } = connection(secrets.asr_api_key, config.endpoint);
  const fields = { model: config.model.trim(), response_format: config.format,
    ...(language ? { language: language.split('-')[0] } : {}) };
  const limits = new URL(url).hostname === 'api.openai.com' ? { bytes: 25_000_000 } : {};
  const source = await openMedia();
  if (!source) throw new Error('MEDIA_CHANGED');
  try {
    const result: Transcript = { text: '', segments: [] };
    for await (const part of meetingAudioParts(source, limits, signal)) {
      signal.throwIfAborted();
      const timeoutMs = 300_000 + Math.ceil(part.bytes / 65_536) * 1000;
      const timeout = AbortSignal.timeout(timeoutMs);
      const upload = meetingMultipartUpload(part, fields, timeoutMs, post, () => {
        if (connection(secrets.asr_api_key, config.endpoint).authorization !== authorization)
          throw new Error('CREDENTIALS_CHANGED');
      });
      try {
        const response = await upload.post(url, { Authorization: authorization }, AbortSignal.any([signal, timeout]));
        signal.throwIfAborted();
        accumulateAudioTranscript(result, await readResult(response), part);
      } catch (error) {
        if (timeout.aborted) throw new Error('TIMEOUT');
        throw error;
      }
    }
    return result;
  } finally {
    await source.close();
  }
}

type ConnectionRequest = Pick<AudioRequest, 'config' | 'secrets' | 'signal'>;

async function doubao({ config, secrets, signal }: ConnectionRequest, openMedia: () => Promise<AudioMediaSource | null>,
  verificationOnly = false) {
  signal.throwIfAborted();
  const options = doubaoFileOptions({ ...config, language: config.language ?? '',
    diarization: config.diarization ?? false, hotwords: config.hotwords ?? '' });
  if (!options) throw new Error('INVALID_PARAMS');
  const result = await transcribeMeetingFileWithDoubao({
    openMedia, fetch: post, readSecret: key => secrets[key] ?? null,
  }, options, signal, () => !signal.aborted, verificationOnly);
  if (!result.ok) throw new Error(result.errorCode);
  return result.transcript;
}

// 旧版 createSilentWavBase64。插件在流式发送时才做 Base64 编码，不读用户的录音。
function createSilentWav(): Buffer {
  const sampleRate = 16_000
  const dataSize = sampleRate * 2
  const wav = Buffer.alloc(44 + dataSize)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + dataSize, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sampleRate, 24)
  wav.writeUInt32LE(sampleRate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataSize, 40)
  return wav
}

export async function testDoubao(request: ConnectionRequest): Promise<void> {
  const { signal, secrets, config } = request;
  const wav = createSilentWav();
  try {
    await doubao({ signal, secrets, config: { ...config, language: '', hotwords: '', diarization: false } },
      async () => ({
        bytes: wav.length, mimeType: 'audio/wav', ext: '.wav',
        async read(offset, length) { return wav.subarray(offset, offset + length); },
        async close() {},
      }), true);
    signal.throwIfAborted();
  } catch (error) {
    throw sanitized(error, signal);
  }
}

function sanitized(error: unknown, signal: AbortSignal): Error {
  if (signal.aborted)
    return new Error(signal.reason === 'CREDENTIALS_CHANGED' ? 'CREDENTIALS_CHANGED' : 'CANCELLED');
  // URL、密钥、路径、录音原文和第三方响应均不得穿过错误回执。
  return new Error(error instanceof Error && errors.has(error.message) ? error.message : 'TRANSPORT_ERROR');
}

export async function transcribe(request: AudioRequest): Promise<Transcript> {
  try {
    const result = await fromFile(request);
    request.signal.throwIfAborted();
    return result;
  } catch (error) {
    throw sanitized(error, request.signal);
  }
}
