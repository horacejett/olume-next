import path from 'node:path';
import { resolveAllowedWecomOutboundFile, type SendFileResult } from '@cindy/im';
import { readChannelToolScope } from '../shared/channelToolScope';

interface WecomPdfCaller {
  sessionId?: string;
  sessionInstanceId?: string;
  remoteHostId?: string;
  mcpCallerKind?: 'root' | 'descendant' | 'unknown';
}

const MAX_PDF_SENDS_PER_TURN = 4;

type WecomPdfResult = SendFileResult | { ok: false; reason: 'ATTACHMENT_LIMIT' };

export function captureWecomPdfSender(caller: WecomPdfCaller, isSessionCurrent: () => boolean) {
  const scope = readChannelToolScope(caller);
  if (!scope || !('pdfDelivery' in scope) || !scope.requesterIsOwner || !scope.inputClientId
    || caller.remoteHostId || caller.mcpCallerKind === 'descendant') return undefined;

  const { im, isConnectionCurrent, attempts, roots } = scope.pdfDelivery;
  const inputClientId = scope.inputClientId;
  const canSend = () => isSessionCurrent() && scope.inputClientId === inputClientId
    && readChannelToolScope(caller) === scope && isConnectionCurrent();
  if (roots.length === 0 || !canSend()) return undefined;

  return async ({ path: filePath, display_name }: { path: string; display_name?: string }): Promise<WecomPdfResult> => {
    if (!canSend()) return { ok: false, reason: 'SCOPE_EXPIRED' };
    const absPath = path.resolve(roots[0]!, filePath);
    if (path.extname(absPath).toLowerCase() !== '.pdf') return { ok: false, reason: 'INVALID_PDF' };
    const canonicalPath = await resolveAllowedWecomOutboundFile(absPath, roots);
    if (!canSend()) return { ok: false, reason: 'SCOPE_EXPIRED' };
    if (!canonicalPath) return { ok: false, reason: 'NOT_FOUND' };
    if (path.extname(canonicalPath).toLowerCase() !== '.pdf') return { ok: false, reason: 'INVALID_PDF' };

    let delivery = attempts.get(canonicalPath);
    if (!delivery) {
      if (attempts.size >= MAX_PDF_SENDS_PER_TURN) return { ok: false, reason: 'ATTACHMENT_LIMIT' };
      delivery = im.sendFile(scope.laneUserId, absPath, display_name, {
        usePendingFrame: false,
        canSend,
        pdf: { roots, canonicalPath },
      }).catch((): SendFileResult => ({ ok: false, reason: 'SEND_FAIL' }));
      attempts.set(canonicalPath, delivery);
    }
    const result = await delivery;
    // A missing confirmation does not establish that WeCom received nothing.
    if (!result.ok && result.reason !== 'SEND_FAIL' && attempts.get(canonicalPath) === delivery) {
      attempts.delete(canonicalPath);
    }
    return canSend() ? result : { ok: false, reason: 'SCOPE_EXPIRED' };
  };
}
