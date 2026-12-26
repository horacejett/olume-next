import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport, SseError } from '@modelcontextprotocol/sdk/client/sse.js';
import {
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  LoggingMessageNotificationSchema,
  TaskStatusNotificationSchema,
  CancelledNotificationSchema,
  type Notification,
  type ClientCapabilities,
  type RequestId,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js';

type AppServerNotification = Notification;
import { RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server';
import { MCP_APPS_EXTENSION } from './protocol.js';

export interface AppServerConfig {
  id: string;
  url: string;
  transport: 'http' | 'sse';
  headers?: Record<string, string>;
}

export type McpAppInitializeFailureCategory =
  'unauthorized' | 'http_client_error' | 'http_server_error' | 'http_redirect' | 'network_error';

/** 只把固定分类、状态码和是否有鉴权质询交给 SDK。 */
export interface McpAppInitializeDiagnostic {
  httpStatus?: number;
  category: McpAppInitializeFailureCategory;
  hasAuthChallenge: boolean;
}

const bearerChallenges = new WeakSet<object>();

/** 跳过带引号的参数，避免把 Basic realm 里的 “, Bearer” 当作 OAuth。 */
function includesBearerScheme(header: string): boolean {
  let quoted = false;
  let start = 0;
  for (let i = 0; i <= header.length; i++) {
    if (quoted && header[i] === '\\') i++;
    else if (header[i] === '"') quoted = !quoted;
    else if (!quoted && (header[i] === ',' || i === header.length)) {
      if (/^\s*Bearer(?!\s*=)(?:\s|$)/i.test(header.slice(start, i))) return true;
      start = i + 1;
    }
  }
  return false;
}

export function hasBearerChallenge(error: unknown): boolean {
  return typeof error === 'object' && error !== null && bearerChallenges.has(error);
}

const initializeDiagnostics = new WeakMap<object, McpAppInitializeDiagnostic>();

function categoryForHttpStatus(status: number): McpAppInitializeFailureCategory | undefined {
  if (status === 401) return 'unauthorized';
  if (status >= 400 && status < 500) return 'http_client_error';
  if (status >= 500 && status < 600) return 'http_server_error';
  if (status >= 300 && status < 400) return 'http_redirect';
  return undefined;
}

function diagnosticFromInitializeFailure(
  error: unknown,
  recordedStatus: number | undefined,
  recordedHasAuthChallenge: boolean,
  networkFailed: boolean,
): McpAppInitializeDiagnostic | undefined {
  const errorCode =
    error instanceof StreamableHTTPError || error instanceof SseError ? error.code : undefined;
  if (errorCode !== undefined && Number.isInteger(errorCode)) {
    const category = categoryForHttpStatus(errorCode);
    if (category) {
      return {
        httpStatus: errorCode,
        category,
        hasAuthChallenge: recordedStatus === errorCode ? recordedHasAuthChallenge : false,
      };
    }
  }
  if (
    networkFailed ||
    (error instanceof SseError && (errorCode === 0 || errorCode === undefined))
  ) {
    return { category: 'network_error', hasAuthChallenge: false };
  }
  if (recordedStatus !== undefined) {
    const category = categoryForHttpStatus(recordedStatus);
    if (category) {
      return { httpStatus: recordedStatus, category, hasAuthChallenge: recordedHasAuthChallenge };
    }
  }
  return undefined;
}

export function mcpAppInitializeDiagnostic(error: unknown): McpAppInitializeDiagnostic | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const attached = initializeDiagnostics.get(error);
  return attached ? { ...attached } : undefined;
}

/** Credentials and the MCP client always stay in Main, never in a View. */
export class AppConnection {
  private createClient(): Client {
    const capabilities = this.peer?.capabilities() ?? {};
    const client = new Client(
      { name: 'OLUME', version: '1.0.0' },
      {
        capabilities: {
          ...capabilities,
          extensions: {
            ...capabilities.extensions,
            [MCP_APPS_EXTENSION]: { mimeTypes: [RESOURCE_MIME_TYPE] },
          },
        },
      },
    );
    if (this.peer) {
      const peer = this.peer;
      const pending = new Map<RequestId, AbortController>();
      client.fallbackRequestHandler = async (request, extra) => {
        const cancelled = new AbortController();
        pending.set(extra.requestId, cancelled);
        try {
          return await peer.request(request, {
            ...extra,
            signal: AbortSignal.any([extra.signal, cancelled.signal]),
          });
        } finally {
          pending.delete(extra.requestId);
        }
      };
      // SDK 1.29 ignores cancellation of numeric request ID 0. Main owns these
      // forwarded handlers, so cancel by exact ID without changing SDK internals.
      client.setNotificationHandler(CancelledNotificationSchema, (message) => {
        const requestId = message.params.requestId;
        if (requestId !== undefined) pending.get(requestId)?.abort(message.params.reason);
      });
    }
    return client;
  }
  private client?: Client;
  private connecting?: Promise<Client>;
  private closed = false;
  private readonly listeners = new Set<(message: AppServerNotification) => void>();
  get isClosed(): boolean {
    return this.closed;
  }

  constructor(
    readonly config: AppServerConfig,
    private readonly peer?: {
      capabilities(): ClientCapabilities;
      request: NonNullable<Client['fallbackRequestHandler']>;
    },
  ) {}

  async getClient(signal?: AbortSignal): Promise<Client> {
    signal?.throwIfAborted();
    if (this.closed) throw new Error('MCP_APP_CONNECTION_CLOSED');
    if (!this.connecting) {
      const client = this.createClient();
      this.client = client;
      const requestInit = { headers: this.config.headers };
      const url = new URL(this.config.url);
      // 仅记录当前握手最后一次请求的有限信息。之后的工具调用不参与诊断。
      let initializeHttpStatus: number | undefined;
      let initializeHasAuthChallenge = false;
      let initializeNetworkFailed = false;
      let initializePending = true;
      let bearerChallenge = false;
      const trackedFetch: FetchLike = async (input, init) => {
        try {
          const response = await fetch(input, init);
          if (initializePending) {
            const method = init?.method?.toUpperCase() ?? 'GET';
            const tolerated405 = this.config.transport === 'http' && method === 'GET' && response.status === 405;
            if (!response.ok && !tolerated405) {
              initializeHttpStatus = response.status;
              const challenge = response.headers.get('www-authenticate');
              initializeHasAuthChallenge = challenge !== null;
              bearerChallenge = response.status === 401 && includesBearerScheme(challenge ?? '');
            } else {
              initializeHttpStatus = undefined;
              initializeHasAuthChallenge = false;
            }
            initializeNetworkFailed = false;
          }
          return response;
        } catch (error) {
          if (initializePending) {
            initializeHttpStatus = undefined;
            initializeHasAuthChallenge = false;
            initializeNetworkFailed = true;
          }
          throw error;
        }
      };
      const transport =
        this.config.transport === 'sse'
          ? new SSEClientTransport(url, {
              requestInit,
              fetch: trackedFetch,
              eventSourceInit: {
                fetch: (input, init) =>
                  trackedFetch(input, { ...init, headers: { ...this.config.headers, ...init?.headers } }),
              },
            })
          : new StreamableHTTPClientTransport(url, { requestInit, fetch: trackedFetch });
      // A transport loss retires only this attempt. A later independent request
      // may connect again; requests already sent are never replayed here.
      const retire = () => {
        if (this.client !== client) return;
        this.client = undefined;
        this.connecting = undefined;
      };
      client.onclose = retire;
      this.connecting = client.connect(transport, { timeout: 30_000 }).then(() => {
        initializePending = false;
        if (this.closed || this.client !== client) throw new Error('MCP_APP_CONNECTION_CLOSED');
        for (const schema of [
          ToolListChangedNotificationSchema,
          ResourceListChangedNotificationSchema,
          PromptListChangedNotificationSchema,
          ResourceUpdatedNotificationSchema,
          LoggingMessageNotificationSchema,
          TaskStatusNotificationSchema,
        ]) {
          client.setNotificationHandler(schema, (message) => {
            this.listeners.forEach((listener) => listener(message));
          });
        }
        client.fallbackNotificationHandler = async (message) => {
          this.listeners.forEach((listener) => listener(message));
        };
        return client;
      }).catch(async (error: unknown) => {
        initializePending = false;
        retire();
        await client.close().catch(() => {});
        if (
          error &&
          typeof error === 'object' &&
          !(error instanceof Error && error.message === 'MCP_APP_CONNECTION_CLOSED')
        ) {
          const diagnostic = diagnosticFromInitializeFailure(
            error,
            initializeHttpStatus,
            initializeHasAuthChallenge,
            initializeNetworkFailed,
          );
          if (diagnostic) initializeDiagnostics.set(error, diagnostic);
          if (diagnostic?.httpStatus === 401 && diagnostic.hasAuthChallenge && bearerChallenge) {
            bearerChallenges.add(error);
          }
        }
        throw error;
      });
    }
    if (!signal) return this.connecting;
    const connecting = this.connecting;
    // Initialization is shared. Cancel only this waiter, leaving peers and the
    // bounded connection attempt intact; observe late failures after cancellation.
    return new Promise<Client>((resolve, reject) => {
      const abort = () => {
        signal.removeEventListener('abort', abort);
        reject(signal.reason);
      };
      signal.addEventListener('abort', abort, { once: true });
      connecting.then(
        (client) => {
          signal.removeEventListener('abort', abort);
          resolve(client);
        },
        (error: unknown) => {
          signal.removeEventListener('abort', abort);
          reject(error);
        },
      );
      if (signal.aborted) abort();
    });
  }

  async tools(signal?: AbortSignal): Promise<Tool[]> {
    const client = await this.getClient(signal);
    const tools: Tool[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = await client.listTools(cursor ? { cursor } : undefined, { signal });
      tools.push(...page.tools);
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('MCP_APP_INVALID_PAGINATION');
      if (cursor) seen.add(cursor);
      if (seen.size > 100 || tools.length > 10_000) throw new Error('MCP_APP_TOOL_LIST_TOO_LARGE');
    } while (cursor);
    return tools;
  }

  async close(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
    await this.client?.close();
  }

  listen(listener: (message: AppServerNotification) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async resource(uri: string, signal?: AbortSignal) {
    const client = await this.getClient(signal);
    const result = await client.readResource({ uri }, { signal });
    if (result.contents.some((item) => item.uri === uri && item._meta?.ui !== undefined))
      return { result };
    let cursor: string | undefined;
    const seen = new Set<string>();
    // Metadata may live on resources/list. servers without listing still support read.
    try {
      do {
        const page = await client.listResources(cursor ? { cursor } : undefined, { signal });
        const resource = page.resources.find((item) => item.uri === uri);
        if (resource) return { result, meta: resource._meta?.ui };
        cursor = page.nextCursor;
        if (cursor && (seen.has(cursor) || seen.size >= 100))
          throw new Error('MCP_APP_INVALID_PAGINATION');
        if (cursor) seen.add(cursor);
      } while (cursor);
    } catch {
      /* Resource reads do not require list support. */
    }
    return { result };
  }
}
