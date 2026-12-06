import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SendFileResult, WecomIM } from '@cindy/im';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { beginChannelToolScope, type ChannelToolScope } from '../../shared/channelToolScope';
import { captureWecomPdfSender } from '../pdfDelivery';

describe('WeCom PDF tool scope', () => {
  const caller = { sessionId: 'session', sessionInstanceId: 'instance' };
  let workspace: string;
  let outside: string;
  let isConnectionCurrent: boolean;
  let isSessionCurrent: boolean;
  let sendFile: ReturnType<typeof vi.fn<WecomIM['sendFile']>>;
  let scope: ChannelToolScope;
  let release: () => void;
  const capture = () => captureWecomPdfSender(caller, () => isSessionCurrent);

  beforeEach(async () => {
    workspace = await mkdtemp(path.join(tmpdir(), 'olume-wecom-pdf-scope-'));
    outside = await mkdtemp(path.join(tmpdir(), 'olume-wecom-pdf-outside-'));
    await writeFile(path.join(workspace, 'report.pdf'), '%PDF-1.7\nreport');
    await writeFile(path.join(outside, 'private.pdf'), '%PDF-1.7\nprivate');
    isConnectionCurrent = true;
    isSessionCurrent = true;
    sendFile = vi.fn<WecomIM['sendFile']>().mockResolvedValue({ ok: true, messageId: 'receipt' });
    scope = {
      channel: 'wecom',
      botId: 'binding',
      laneUserId: 'group/original',
      chatId: 'original',
      chatKind: 'group',
      requesterIsOwner: true,
      companion: false,
      inputClientId: 'persisted-input',
      pdfDelivery: { im: { sendFile }, isConnectionCurrent: () => isConnectionCurrent, roots: [workspace], attempts: new Map() },
    };
    release = beginChannelToolScope({ ...caller, scope });
  });

  afterEach(async () => {
    release();
    await Promise.all([workspace, outside].map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('sends a canonical PDF once to the original binding and leaves the receipt for terminal deduplication', async () => {
    const send = capture()!;
    const absolute = path.join(workspace, 'report.pdf');
    const canonicalPath = await realpath(absolute);
    const results = await Promise.all([send({ path: 'report.pdf' }), send({ path: absolute })]);
    expect(results).toEqual(Array(2).fill({ ok: true, messageId: 'receipt' }));
    expect(sendFile).toHaveBeenCalledExactlyOnceWith(
      'group/original', absolute, undefined,
      { usePendingFrame: false, canSend: expect.any(Function), pdf: { roots: [workspace], canonicalPath } },
    );
    expect('pdfDelivery' in scope && [...scope.pdfDelivery.attempts.keys()]).toEqual([canonicalPath]);
  });

  it('rejects paths and symlinks outside the turn workspace', async () => {
    const privatePath = path.join(outside, 'private.pdf');
    await symlink(privatePath, path.join(workspace, 'escape.pdf'), 'file');
    const send = capture()!;
    expect(await send({ path: privatePath })).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(await send({ path: 'escape.pdf' })).toEqual({ ok: false, reason: 'NOT_FOUND' });
    expect(await send({ path: 'report.txt' })).toEqual({ ok: false, reason: 'INVALID_PDF' });
    expect(sendFile).not.toHaveBeenCalled();
  });

  it('rejects other instances, descendants, remote tasks and missing input receipts', () => {
    expect(captureWecomPdfSender({ ...caller, sessionInstanceId: 'wrong' }, () => true)).toBeUndefined();
    expect(captureWecomPdfSender({ ...caller, mcpCallerKind: 'descendant' }, () => true)).toBeUndefined();
    expect(captureWecomPdfSender({ ...caller, remoteHostId: 'ssh' }, () => true)).toBeUndefined();
    delete scope.inputClientId;
    expect(capture()).toBeUndefined();
  });

  it('prevents a captured call from using another turn or a replaced connection', async () => {
    const send = capture()!;
    isConnectionCurrent = false;
    expect(await send({ path: 'report.pdf' })).toEqual({ ok: false, reason: 'SCOPE_EXPIRED' });
    isConnectionCurrent = true;
    isSessionCurrent = false;
    expect(await send({ path: 'report.pdf' })).toEqual({ ok: false, reason: 'SCOPE_EXPIRED' });
    isSessionCurrent = true;
    release();
    release = beginChannelToolScope({ ...caller, scope: { ...scope, inputClientId: 'next' } });
    expect(await send({ path: 'report.pdf' })).toEqual({ ok: false, reason: 'SCOPE_EXPIRED' });
    expect(sendFile).not.toHaveBeenCalled();
  });

  it('permits retry after a definite upload failure but preserves an unconfirmed delivery', async () => {
    const send = capture()!;
    const definite: SendFileResult = { ok: false, reason: 'UPLOAD_FAIL' };
    const unconfirmed: SendFileResult = { ok: false, reason: 'SEND_FAIL' };
    sendFile.mockResolvedValueOnce(definite).mockResolvedValueOnce(unconfirmed);
    expect(await send({ path: 'report.pdf' })).toEqual(definite);
    expect(await send({ path: 'report.pdf' })).toEqual(unconfirmed);
    expect(await send({ path: 'report.pdf' })).toEqual(unconfirmed);
    expect(sendFile).toHaveBeenCalledTimes(2);
  });
});
