import { expect, it, vi } from 'vitest';

import { createTelegramApiClient, fetchTelegramDownload } from '../api.js';

it('uses the same transport for downloads, multipart and JSON without exposing the bot token', async () => {
  const token = '98765:example';
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    throw new Error('failed ' + String(input), { cause: { code: 'ENETUNREACH' } });
  });
  const api = createTelegramApiClient(token, fetcher);
  const signal = AbortSignal.timeout(1_000);
  await expect(fetchTelegramDownload(api, 'images/x.jpg', signal))
    .rejects.toThrow('failed https://api.telegram.org/file/bot[redacted]/images/x.jpg (ENETUNREACH)');
  expect(fetcher).toHaveBeenCalledWith(api.fileUrl('images/x.jpg'), { signal });
  await expect(api.callForm('sendPhoto', new FormData()))
    .rejects.toThrow('failed https://api.telegram.org/bot[redacted]/sendPhoto (ENETUNREACH)');
  fetcher.mockResolvedValueOnce(Response.json({ ok: false, error_code: 429,
    description: 'busy ' + encodeURIComponent(token), parameters: { retry_after: 7 } }));
  await expect(api.call('getUpdates')).rejects.toMatchObject({
    message: 'telegram getUpdates failed: 429 busy [redacted]', errorCode: 429, retryAfterSec: 7,
  });
  fetcher.mockRejectedValueOnce(new DOMException(token, 'TimeoutError'));
  await expect(api.call('getFile')).rejects.toMatchObject({ name: 'TimeoutError', message: '[redacted]' });
});
