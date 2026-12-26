// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 remote-agent/controller/runClient.ts。
// Host 收到的是结构化回包，不携带桌面进程内 WeakMap 记录的发送诊断。
import { DeviceLinkError, REMOTE_AGENT_CHANNEL, shortDeviceRef } from '@cindy/device-link';
import { BRAND_NAME } from '../../../../packages/maker-shared/src/branding.js';

export function remoteAgentLinkError(error: unknown, target?: string): Error {
  const code = (error as { code?: unknown })?.code;
  const message = error instanceof Error
    ? error.message
    : typeof (error as { message?: unknown })?.message === 'string'
      ? (error as { message: string }).message
      : 'remote agent request failed';
  if (code === 'CHANNEL_NOT_ALLOWED') {
    return Object.assign(
      new Error(`[REMOTE_AGENT_PEER_TOO_OLD] ${BRAND_NAME} on the other computer is too old to run agents for this computer.`),
      { code: 'REMOTE_AGENT_PEER_TOO_OLD' },
    );
  }
  const envelopeCode = /^\[([A-Z_]+)\]/.exec(message)?.[1];
  const causeCode = typeof code === 'string' && code !== 'IPC_ERROR' ? code : envelopeCode;
  const displayCode = remoteAgentLinkGuidanceCode(causeCode);
  const diagnostic = displayCode && causeCode && envelopeCode !== causeCode ? `[${causeCode}] ${message}` : message;
  const keepRemoteError = (displayCode !== undefined && envelopeCode === displayCode)
    || ((code === 'ACCESS_REVOKED' || code === 'REMOTE_DISABLED')
      && envelopeCode?.startsWith('REMOTE_AGENT_SHARE_') === true)
    || (!displayCode && /^\[REMOTE_[A-Z_]+\]/.test(message));
  const context = target ? `\nrequestedTarget=${shortDeviceRef(target)}; channel=${REMOTE_AGENT_CHANNEL}` : '';
  const wrapped = new Error(
    keepRemoteError ? message : `[${displayCode ?? 'REMOTE_AGENT_UNAVAILABLE'}] ${diagnostic}${context}`,
    error instanceof DeviceLinkError && error.inFlight === false ? { cause: error } : undefined,
  );
  const preservedCode = typeof code === 'string'
    ? code
    : causeCode && !displayCode && !causeCode.startsWith('REMOTE_AGENT_')
      ? causeCode
      : undefined;
  return preservedCode ? Object.assign(wrapped, { code: preservedCode }) : wrapped;
}

function remoteAgentLinkGuidanceCode(code: string | undefined): string | undefined {
  switch (code) {
    case 'TIMEOUT': case 'INVOKE_TIMEOUT': case 'DEVICE_LINK_TIMEOUT': return 'REMOTE_AGENT_TIMEOUT';
    case 'BACKPRESSURE': case 'DEVICE_LINK_BUSY': return 'REMOTE_AGENT_LINK_BUSY';
    case 'DEVICE_UNRESPONSIVE': case 'DEVICE_LINK_DEVICE_UNRESPONSIVE': return 'REMOTE_AGENT_UNRESPONSIVE';
    case 'DEVICE_OFFLINE': case 'DEVICE_LINK_DEVICE_OFFLINE': return 'REMOTE_AGENT_OFFLINE';
    case 'ACCESS_REVOKED': case 'REMOTE_DISABLED':
    case 'DEVICE_LINK_ACCESS_REVOKED': case 'DEVICE_LINK_REMOTE_DISABLED': return 'REMOTE_AGENT_ACCESS_DENIED';
    default: return undefined;
  }
}
