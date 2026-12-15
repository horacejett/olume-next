import { describe, expect, it, vi } from 'vitest';
import { reactToMessageAutomatically } from '../../channelIM.js';
import type { IMHost } from '../../types.js';
import { createFeishuIM } from '../index.js';
import * as outbound from '../outbound.js';

describe('Feishu automatic replies', () => {
  it.each([[undefined, undefined], [true, true], [true, false], [false, true], [false, false]])(
    'keeps reactions=%s independent of progressCard=%s',
    async (reactions, progressCard) => {
      const im = createFeishuIM({ secrets: { read: () => null } } as unknown as IMHost, {
        ipc: false,
        reactionsEnabled: reactions == null ? undefined : () => reactions,
        resultOnlyReplies: progressCard == null ? undefined : () => !progressCard,
      });
      const add = vi.spyOn(outbound, 'addReaction').mockResolvedValue('reaction-id');
      const send = vi.spyOn(outbound, 'sendCardRaw').mockResolvedValue({ messageId: 'om_new' });
      const patch = vi.spyOn(outbound, 'patchCardRaw').mockResolvedValue(undefined);
      try {
        const token = await reactToMessageAutomatically(im, 'om_question', 'Typing');
        expect(token).toBe(reactions !== false ? 'reaction-id' : null);
        const stream = await im.startStreamingText('ou_owner');
        stream.replace('progress');
        expect(send).toHaveBeenCalledTimes(progressCard !== false ? 1 : 0);
        await stream.finalize('answer');
        expect(send).toHaveBeenCalledTimes(1);
        expect(patch).toHaveBeenCalledTimes(progressCard !== false ? 1 : 0);
        expect(add).toHaveBeenCalledTimes(reactions !== false ? 1 : 0);
        expect(await im.reactToMessage('om_question', 'THUMBSUP')).toBe('reaction-id');
        expect(add).toHaveBeenLastCalledWith('om_question', 'THUMBSUP');
      } finally {
        add.mockRestore();
        send.mockRestore();
        patch.mockRestore();
        await im.dispose();
      }
    },
  );
});
