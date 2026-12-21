import { expect, it, vi } from 'vitest';
import {
  capturePluginInteraction, confirmPluginInteraction, runPluginInteraction,
} from '../pluginInteractionCommandsCore.js';

it.each(['owner', 'hold', 'revision', 'current'])('checks %s after a pending confirmation before recording its decision', async change => {
  let owner = 'a', hold = 1, revision = 1;
  const confirm = Promise.withResolvers<boolean>(), publish = vi.fn();
  const check = capturePluginInteraction({ owner: () => owner, profileHoldGeneration: () => hold, assertWritable() {} }, () => {
    if (revision !== 1) throw Error('revision');
  });
  const pending = runPluginInteraction(check, async () => {
    const approved = await confirmPluginInteraction(() => confirm.promise, () => { try { check(); return true; } catch { return false; } });
    if (approved !== undefined) publish(approved);
  });
  if (change === 'owner') owner = 'b';
  if (change === 'hold') hold++;
  if (change === 'revision') revision++;
  confirm.resolve(true);
  if (change === 'current') {
    await pending;
    expect(publish.mock.calls).toEqual([[true]]);
  } else {
    await expect(pending).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
  }
});
