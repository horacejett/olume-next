export interface Meeting {
  hash: string;
  title: string;
  originalName: string;
  bytes: number;
  duration: number;
  createdAt: number;
  ext: string;
  state: 'pending' | 'ready' | 'deleting';
}
export interface AudioInput {
  name: string;
  bytes: ArrayBuffer;
  duration: number;
}
export interface Host {
  library(request: Record<string, unknown>): Promise<Record<string, unknown>>;
  send(request: Record<string, unknown>): Promise<Record<string, unknown>>;
}
export interface PanelRequest {
  id: string;
  op: string;
  payload?: unknown;
}
export interface PanelReply {
  id: string;
  type: 'ack' | 'result';
  ok?: boolean;
  value?: unknown;
  error?: string;
}
