import { createHash } from 'node:crypto';
import path from 'node:path';
import type { PiEvidence } from './pi-evidence.js';

export function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
export function legacyPiSessionsRoot(userData: string, ownerId: string) {
  return path.join(userData, 'pi-agent-home', 'sessions', 'legacy', digest(ownerId));
}

export interface ChatAttachment {
  name: string;
  relative: string;
  bytes: Buffer;
  hash: string;
}
export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: number;
  attachments: ChatAttachment[];
}
export interface AgentSegment {
  role: 'thinking' | 'tool_use' | 'tool_result';
  text: string;
  createdAt: number;
  attachments: ChatAttachment[];
  toolUseId?: string;
  toolName?: string;
  input?: Record<string, unknown>;
  isRedacted?: boolean;
}
export interface HistoryPlan {
  kind?: 'agent';
  piEvidence?: PiEvidence;
  key: string;
  sourceRoot: string;
  identity: string;
  digest: string;
  title: string;
  createdAt: number;
  messages: (ChatMessage | AgentSegment)[];
  archive: string;
  metadata: string;
}
export interface ChatPlan extends HistoryPlan {
  messages: ChatMessage[];
}
/** 源内容以字面文本展示，避免旧 Markdown 的远程图片和应用协议自动执行。 */
export function literalHistory(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const fence = '`'.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return `${fence}text\n${text}\n${fence}`;
}
