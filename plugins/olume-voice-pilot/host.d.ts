interface PilotStart {
  mode: 'guide' | 'assist';
  source: 'voice' | 'text';
  engine?: 'vision' | 'background' | 'preview' | 'local';
  text: string;
}
interface PilotSnapshot {
  supported: boolean;
  voiceSupported: boolean;
  phase: string;
  message: string;
  id?: string;
  mode?: string;
  source?: string;
  engine?: string;
  modelLabel?: string;
}
interface PilotRoute {
  agentKind: 'cc' | 'codex' | 'pi';
  providerId: string;
  model: string;
  effort: string;
  fastMode: boolean | 'ultrafast';
}
interface PilotTask {
  taskId: string;
  revision: number;
  permissionMode?: string;
  planModeEnabled?: boolean;
  resolvedConfig: PilotRoute;
  hidden: boolean;
  status: string;
}
interface PilotRun {
  taskId: string;
  runId: string;
  status: string;
  acceptedConfig: PilotRoute;
  inputMessageId: string;
  outputMessageId?: string;
  inputClientIds?: string[];
}
interface PilotMessage {
  id: string;
  role: string;
  content: unknown;
}
interface PilotHostEvent {
  type: string;
  name?: string;
  method?: string;
  params?: { id: string; sessionId: string; prompt?: string; kind?: 'plan' | 'check'; jpeg?: string };
}
type PilotTaskRequest =
  | { kind: 'models' }
  | { kind: 'capabilities' }
  | {
      kind: 'create';
      requestKey: string;
      title: string;
      hidden: true;
      isolatedWorkspace: true;
      route?: PilotRoute;
    }
  | { kind: 'get'; taskId: string }
  | {
      kind: 'send';
      taskId: string;
      expectedRevision: number;
      requestKey: string;
      text: string;
      attachments?: { base64: string; name: string }[];
    }
  | { kind: 'getRun'; runId: string }
  | { kind: 'cancel'; runId: string; requestKey: string }
  | { kind: 'readMessages'; taskId: string; limit: number; after?: string };
interface PilotTaskReplies {
  models: { models: { route: PilotRoute }[] };
  capabilities: { operations: string[]; hiddenTasks: boolean; messageAttachments?: { kinds: string[] } };
  create: PilotTask;
  get: PilotTask;
  send: PilotRun;
  getRun: PilotRun;
  cancel: PilotRun;
  readMessages: { items: PilotMessage[]; nextCursor?: string };
}
declare const cindy: {
  onHostMessage?(handler: (event: PilotHostEvent) => void): () => void;
  send<Request extends PilotTaskRequest>(
    input: Request & { type: 'tasks-request' },
  ): Promise<{
    ok: boolean;
    data?: PilotTaskReplies[Request['kind']];
    error?: { code: string };
  }>;
  node: {
    request(input: {
      method: string;
      params: unknown;
      timeoutMs: number;
    }): Promise<{ ok: boolean; result?: PilotSnapshot }>;
  };
};
interface PilotProcess extends NodeJS.EventEmitter {
  stdin: import('node:stream').Writable;
  stdout: import('node:stream').Readable;
  pid?: number;
  exitCode: number | null;
  signalCode: string | null;
  kill(signal: NodeJS.Signals): boolean;
}
interface PilotOptions {
  launch?: (path: string, args: string[], options: import('node:child_process').SpawnOptions) => PilotProcess;
  available?: boolean;
  voice?: boolean;
  startupTimeout?: number;
  modelTimeout?: number;
  notify?: (method: string, params: Record<string, unknown>) => void;
}
