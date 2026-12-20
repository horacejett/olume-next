// 沿用 OLume 的官方 MCP SDK 接入，WeKnora、RAGFlow 和 GBrain 共用传输层。
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export interface McpCallToolResult {
  structuredContent?: Record<string, unknown>
  content?: { type?: string; text?: string }[]
  isError?: boolean
}

/**
 * 客户端抽象：支持按端点发现已授权的工具。
 * 默认实现是 @modelcontextprotocol/sdk 的 Client；单测注入 fake 实现（禁真实外呼）。
 */
export interface McpClientLike {
  listTools?(params?: {cursor?: string}): Promise<{tools: {name: string}[]; nextCursor?: string}>
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<McpCallToolResult>
  close(): Promise<void>
}

/** 客户端工厂：给定 MCP 端点与认证头，完成 initialize 握手后返回已连接客户端 */
export type McpClientFactory = (
  endpoint: string,
  headers: Record<string, string>,
) => Promise<McpClientLike>

/** 默认工厂：真实 SDK Client + StreamableHTTPClientTransport，connect() 即 initialize 握手 */
export const createMcpClient = (fetchImpl: typeof fetch): McpClientFactory => async (endpoint, headers) => {
  const client = new Client({ name: 'olume-knowledge', version: '1.0.0' }, { capabilities: {} })
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers },
    fetch: fetchImpl,
  })
  try {
    await client.connect(transport)
    return client as unknown as McpClientLike
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
}
