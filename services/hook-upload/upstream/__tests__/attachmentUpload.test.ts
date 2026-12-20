import { TELEGRAM_UPLOAD_CHUNK } from '../index.ts';
import { expect, it, vi } from 'vitest';
import { createAttachmentUpload } from '../attachmentUpload';
it('retries only the missing acknowledgement and reports acknowledged progress', async () => {
  const offsets: number[] = [];
  const progress = vi.fn();
  const ids = new Set<string>();
  const requests = new Set<string>();
  const upload = createAttachmentUpload(async (_, frame) => {
    expect(frame.toString('utf8', 0, 4)).toBe('CTG1');
    requests.add(frame.toString('utf8', 4, 40));
    ids.add(frame.toString('utf8', 40, 76));
    offsets.push(frame.readUInt32BE(80));
    expect(frame.at(-1)).toBe(42);
    return offsets.length === 2 ? 'retry' : 'ok';
  });
  const id = await upload(Buffer.alloc(TELEGRAM_UPLOAD_CHUNK + 3, 42), progress);
  expect(ids).toEqual(new Set([id]));
  expect(requests.size).toBe(3);
  expect(offsets).toEqual([0, TELEGRAM_UPLOAD_CHUNK, TELEGRAM_UPLOAD_CHUNK]);
  expect(progress.mock.calls).toEqual([[99], [100]]);
});

it('checks cancellation before reading the next chunk', async () => {
  const abort = new AbortController();
  const send = vi.fn(async () => { abort.abort(); return 'ok' as const; });
  await expect(createAttachmentUpload(send)(Buffer.alloc(TELEGRAM_UPLOAD_CHUNK + 1), undefined,
    () => abort.signal.throwIfAborted())).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});
