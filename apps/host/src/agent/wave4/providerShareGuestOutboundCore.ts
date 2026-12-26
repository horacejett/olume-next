// Copyright 2026 XD Inc. Apache-2.0。取自 makecindy/cindy v0.1.206 #24948。
// #24978 的执行电脑链路只使用以下三个接口。此处不装配同区来宾对话出站。
export interface ShareOutboundAccess {
  readonly shareId: string;
  readonly memberId: string;
  readonly hostDeviceId: string;
  readonly accessEpoch: number;
  assertCurrent(): void;
}

export interface ShareOutboundReply {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { code?: string; message?: string };
}

export interface ShareOutboundSendOptions {
  beforeDispatch(): void;
  preSend(): void;
  readonly cancelBeforeWrite: AbortSignal;
  onRequestWritten(): void;
}
