/**
 * ACP v1 wire subset needed to initialize the plugin transport.
 * Source: https://agentclientprotocol.com (schema/v1/schema.json).
 */

export const ACP_PROTOCOL_VERSION = 1;

/** JSON-RPC error codes defined by ACP v1 on top of the JSON-RPC 2.0 reserved range. */
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INTERNAL_ERROR = -32603;

export type AcpRecord = Record<string, unknown>;

export interface AcpAgentCapabilities {
  loadSession: boolean;
  promptCapabilities: { image: boolean; audio: boolean; embeddedContext: boolean };
  mcpCapabilities: { http: boolean; sse: boolean };
  sessionCapabilities: { resume: boolean; close: boolean; list: boolean; additionalDirectories: boolean; systemPrompt: boolean };
}

export interface AcpAuthMethod { id: string; name: string; type?: string }

export interface AcpInitializeResult {
  protocolVersion: number;
  agentCapabilities: AcpAgentCapabilities;
  authMethods: AcpAuthMethod[];
  /** Explicit handshake value, separately from ACP's default of false. */
  reportedImageInput?: boolean;
  agentInfo?: { name: string; title?: string; version: string };
  /** The agent takes ACP_STEERING_METHOD (top-level `_meta.steering.supported`). */
  steering: boolean;
  /** The agent honors ACP_PERMISSION_GATE_SCOPE turns (top-level `_meta.permissionGate.supported`). */
  permissionGate: boolean;
}

export function asRecord(value: unknown): AcpRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AcpRecord : {};
}

export function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

/** `{}` (present) means supported; absent or `null` means unsupported. */
function capabilityPresent(value: unknown): boolean {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeInitializeResult(raw: unknown): AcpInitializeResult {
  const result = asRecord(raw);
  const caps = asRecord(result.agentCapabilities);
  const prompt = asRecord(caps.promptCapabilities);
  const mcp = asRecord(caps.mcpCapabilities);
  const session = asRecord(caps.sessionCapabilities);
  const sessionSnake = asRecord(caps.session_capabilities);
  const agentInfo = asRecord(result.agentInfo);
  const name = asNonEmptyString(agentInfo.name);
  const version = asNonEmptyString(agentInfo.version);
  return {
    protocolVersion: typeof result.protocolVersion === 'number' ? result.protocolVersion : -1,
    agentCapabilities: {
      loadSession: asBoolean(caps.loadSession) || asBoolean(caps.load_session),
      promptCapabilities: {
        image: asBoolean(prompt.image),
        audio: asBoolean(prompt.audio),
        embeddedContext: asBoolean(prompt.embeddedContext),
      },
      mcpCapabilities: { http: asBoolean(mcp.http), sse: asBoolean(mcp.sse) },
      sessionCapabilities: {
        resume: capabilityPresent(session.resume) || capabilityPresent(sessionSnake.resume),
        close: capabilityPresent(session.close) || capabilityPresent(sessionSnake.close),
        list: capabilityPresent(session.list) || capabilityPresent(sessionSnake.list),
        additionalDirectories: capabilityPresent(session.additionalDirectories)
          || capabilityPresent(sessionSnake.additionalDirectories)
          || capabilityPresent(sessionSnake.additional_directories),
        systemPrompt: capabilityPresent(session.systemPrompt),
      },
    },
    ...(typeof prompt.image === 'boolean' ? { reportedImageInput: prompt.image } : {}),
    authMethods: Array.isArray(result.authMethods)
      ? result.authMethods.flatMap((entry) => {
          const method = asRecord(entry);
          const id = asNonEmptyString(method.id);
          const methodName = asNonEmptyString(method.name);
          if (!id || !methodName) return [];
          const type = asNonEmptyString(method.type);
          return [{ id, name: methodName, ...(type ? { type } : {}) }];
        })
      : [],
    ...(name && version
      ? { agentInfo: { name, version, ...(asNonEmptyString(agentInfo.title) ? { title: agentInfo.title as string } : {}) } }
      : {}),
    steering: asRecord(asRecord(result._meta).steering).supported === true,
    permissionGate: asRecord(asRecord(result._meta).permissionGate).supported === true,
  };
}
