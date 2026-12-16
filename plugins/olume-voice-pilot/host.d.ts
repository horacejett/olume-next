interface PilotStart {
  mode: 'guide' | 'assist';
  source: 'voice' | 'text';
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
}
declare const cindy: {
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
}
