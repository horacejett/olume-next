import type { FetchLike } from "@modelcontextprotocol/client";
import { Client } from "@modelcontextprotocol/client";
export type McpHttpTransport = "streamable_http" | "sse";
export type McpProtocolVersion = "legacy" | "modern";
interface McpClientOptions {
    endpoint: URL;
    transport: McpHttpTransport;
    fetcher?: FetchLike;
    headers?: HeadersInit;
    redirect?: RequestRedirect;
    signal?: AbortSignal;
    protocolVersion?: McpProtocolVersion;
    terminateSession?: boolean;
    retryOnSessionNotFound?: boolean;
    mapError?: (error: unknown) => unknown;
}
export declare function withMcpClient<T>(options: McpClientOptions, run: (client: Client) => Promise<T>): Promise<T>;
/** Preserve Streamable HTTP authentication diagnostics before the SDK consumes the body. */
export declare function createMcpDiagnosticFetch(fetcher: FetchLike, transport: McpHttpTransport, label: string): FetchLike;
export {};
