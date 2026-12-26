import {
  buildOpenAiTranscriptionPrompt,
  type AsrEvent,
  type AsrProvider,
  type AsrRecognitionHints,
} from '@cindy/voice-input-core';

import {
  isLoopbackCustomAsrUrl,
  validateVoiceInputCustomAsrHttpUrl,
} from '../../shared/voiceInputCustomAsr.js';
import { outboundFetch } from '../maker-host/outbound-fetch.js';
import { openAiLanguageCode } from './language.js';
import {
  fileNameForMimeType,
  isRecord,
  makePcm16Wav,
  transcriptionErrorMessage,
} from './LiteLlmTranscriptionProvider.js';
import { isStandaloneAsrGatewayEndpoint, STANDALONE_ASR_GATEWAY_ERROR } from './customAsrProviderReuse.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 15_000;
const PROBE_SAMPLE_RATE = 16_000;
const PROBE_SAMPLES = 8_000;
const DEFAULT_MISSING_CREDENTIAL_MESSAGE = 'API key is required for custom HTTP batch ASR.';

export type OpenAiCompatibleTranscriptionProviderOptions = {
  endpointUrl: string;
  readGatewayUrl?: () => string;
  beforeDispatch?: () => void;
  apiKey: string | null;
  allowUnauthenticated?: boolean;
  model: string;
  sourceLanguage?: string;
  recognitionHints?: AsrRecognitionHints;
  timeoutMs?: number;
  probeTimeoutMs?: number;
  missingCredentialMessage?: string;
};

export type OpenAiCompatibleAudioFileTranscriptionInput = {
  endpointUrl: string;
  apiKey: string | null;
  allowUnauthenticated?: boolean;
  model: string;
  sourceLanguage?: string;
  prompt?: string;
  recognitionHints?: AsrRecognitionHints;
  bytes: Buffer | Uint8Array;
  signal?: AbortSignal;
  beforeDispatch?: () => void;
  mimeType?: string;
  fileName?: string;
  timeoutMs?: number;
  missingCredentialMessage?: string;
};

export class OpenAiCompatibleTranscriptionHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'OpenAiCompatibleTranscriptionHttpError';
    this.status = status;
  }
}

export class OpenAiCompatibleTranscriptionProvider implements AsrProvider {
  private readonly endpointUrl: string;
  private readonly readGatewayUrl?: () => string;
  private readonly beforeDispatch?: () => void;
  private readonly apiKey: string | null;
  private readonly allowUnauthenticated: boolean;
  private readonly model: string;
  private readonly sourceLanguage: string;
  private readonly recognitionHints?: AsrRecognitionHints;
  private readonly timeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly missingCredentialMessage: string;
  private chunks: Buffer[] = [];
  private callback: (event: AsrEvent) => void = () => {};
  private run?: AbortController;

  constructor(options: OpenAiCompatibleTranscriptionProviderOptions) {
    this.endpointUrl = options.endpointUrl;
    this.readGatewayUrl = options.readGatewayUrl;
    this.beforeDispatch = options.beforeDispatch;
    this.apiKey = options.apiKey?.trim() || null;
    this.allowUnauthenticated = options.allowUnauthenticated === true;
    this.model = options.model.trim();
    this.sourceLanguage = options.sourceLanguage ?? 'auto';
    this.recognitionHints = options.recognitionHints;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? PROBE_TIMEOUT_MS;
    this.missingCredentialMessage = options.missingCredentialMessage ?? DEFAULT_MISSING_CREDENTIAL_MESSAGE;
  }

  onEvent(callback: (event: AsrEvent) => void): void {
    this.callback = callback;
  }

  async start(): Promise<void> {
    assertOpenAiCompatibleEndpointAndAuth(
      this.endpointUrl,
      this.apiKey,
      this.allowUnauthenticated,
      this.model,
      this.missingCredentialMessage,
    );
    this.run?.abort();
    this.run = new AbortController();
    this.chunks = [];
    this.callback({ type: 'connected', at: Date.now() });
  }

  appendAudio(chunk: ArrayBuffer): void {
    if (!this.run) return;
    this.chunks.push(Buffer.from(chunk));
  }

  async flushAudio(): Promise<void> {
    const signal = this.run?.signal;
    if (!signal || this.chunks.length === 0) return;
    const pcm = Buffer.concat(this.chunks);
    if (pcm.length === 0) return;

    const wav = makePcm16Wav(pcm, PROBE_SAMPLE_RATE);
    const transcript = await transcribeOpenAiCompatibleAudioFile({
      endpointUrl: this.endpointUrl,
      apiKey: this.apiKey,
      allowUnauthenticated: this.allowUnauthenticated,
      model: this.model,
      sourceLanguage: this.sourceLanguage,
      recognitionHints: this.recognitionHints,
      bytes: wav,
      signal,
      beforeDispatch: () => this.assertCanDispatch(),
      mimeType: 'audio/wav',
      fileName: 'dictation.wav',
      timeoutMs: this.timeoutMs,
      missingCredentialMessage: this.missingCredentialMessage,
    }).catch((error: unknown) => {
      if (signal.aborted) return;
      const message = error instanceof Error ? error.message : String(error);
      this.callback({ type: 'error', message, at: Date.now() });
      throw error;
    });
    if (!signal.aborted && transcript) {
      // 请求发出后仍可能切换账号，旧听写结果不能流入新账号。
      this.assertCanDispatch();
      this.callback({ type: 'stable', text: transcript, at: Date.now() });
    }
  }

  private assertCanDispatch(): void {
    if (this.readGatewayUrl && isStandaloneAsrGatewayEndpoint(this.endpointUrl, this.readGatewayUrl())) {
      throw new Error(STANDALONE_ASR_GATEWAY_ERROR);
    }
    this.beforeDispatch?.();
  }

  async probeConnection(): Promise<void> {
    const signal = this.run?.signal;
    const pcm = Buffer.alloc(PROBE_SAMPLES * 2);
    const wav = makePcm16Wav(pcm, PROBE_SAMPLE_RATE);
    await transcribeOpenAiCompatibleAudioFile({
      endpointUrl: this.endpointUrl,
      apiKey: this.apiKey,
      allowUnauthenticated: this.allowUnauthenticated,
      model: this.model,
      sourceLanguage: 'auto',
      bytes: wav,
      signal,
      beforeDispatch: () => this.assertCanDispatch(),
      mimeType: 'audio/wav',
      fileName: 'probe.wav',
      timeoutMs: this.probeTimeoutMs,
      missingCredentialMessage: this.missingCredentialMessage,
    });
  }

  async stop(): Promise<void> {
    if (!this.run) return;
    this.run.abort();
    this.run = undefined;
    this.chunks = [];
    this.callback({ type: 'disconnected', at: Date.now() });
  }

  dispose(): Promise<void> {
    return this.stop();
  }
}

export async function transcribeOpenAiCompatibleAudioFile(
  input: OpenAiCompatibleAudioFileTranscriptionInput,
): Promise<string> {
  const apiKey = input.apiKey?.trim() || null;
  const allowUnauthenticated = input.allowUnauthenticated === true;
  const model = input.model.trim();
  const missingCredentialMessage = input.missingCredentialMessage ?? DEFAULT_MISSING_CREDENTIAL_MESSAGE;
  assertOpenAiCompatibleEndpointAndAuth(
    input.endpointUrl,
    apiKey,
    allowUnauthenticated,
    model,
    missingCredentialMessage,
  );

  const bytes = input.bytes instanceof Buffer ? input.bytes : Buffer.from(input.bytes);
  if (bytes.byteLength === 0) return '';
  const exact = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const fileName = input.fileName?.trim() || fileNameForMimeType(input.mimeType);
  const mimeType = input.mimeType?.trim() || 'application/octet-stream';

  const form = new FormData();
  form.set('model', model);
  const language = openAiLanguageCode(input.sourceLanguage ?? 'auto');
  if (language) form.set('language', language);
  const prompt = input.prompt?.trim() || buildOpenAiTranscriptionPrompt(input.recognitionHints);
  if (prompt) form.set('prompt', prompt);
  form.set('file', new Blob([exact], { type: mimeType }), fileName);

  const headers: Record<string, string> = apiKey
    ? { Authorization: `Bearer ${apiKey}` }
    : {};

  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
  const timer = setTimeout(() => {
    controller.abort(new Error(`Transcription request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  let response: Response;
  let text: string;
  try {
    // 代理解析可能异步等待。请求发出前再检查一次，期间换号或撤权时不上传音频。
    const check = () => {
      signal.throwIfAborted();
      input.beforeDispatch?.();
    };
    check();
    response = await outboundFetch(input.endpointUrl, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: form,
      signal,
    }, check);
    text = await response.text();
    signal.throwIfAborted();
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    const message = error instanceof Error ? error.message : String(error);
    if (apiKey && message.includes(apiKey)) throw new Error(message.replaceAll(apiKey, '[redacted]'));
    throw error;
  } finally {
    clearTimeout(timer);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = null;
  }

  if (!response.ok) {
    const rawDetail = transcriptionErrorMessage(parsed, text, response.status);
    const safeDetail = apiKey ? rawDetail.replaceAll(apiKey, '[redacted]') : rawDetail;
    throw new OpenAiCompatibleTranscriptionHttpError(
      response.status,
      `HTTP ${response.status}: ${safeDetail}`,
    );
  }

  if (!isRecord(parsed) || typeof parsed.text !== 'string') {
    throw new Error('Invalid transcription response: missing text field');
  }
  return parsed.text.trim();
}

function assertOpenAiCompatibleEndpointAndAuth(
  endpointUrl: string,
  apiKey: string | null,
  allowUnauthenticated: boolean,
  model: string,
  missingCredentialMessage: string,
): void {
  const urlError = validateVoiceInputCustomAsrHttpUrl(endpointUrl);
  if (urlError) throw new Error(urlError);
  if (!model) throw new Error('customAsr.model is required');
  if (!apiKey) {
    if (allowUnauthenticated && isLoopbackCustomAsrUrl(endpointUrl)) return;
    throw new Error(missingCredentialMessage);
  }
}
