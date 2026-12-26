import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createSetupTransferSource, requestSetupTransfer } from '../transfer.js';

describe('setup skill transfer remains bound to the source account', () => {
  it.each(['lookup', 'description', 'confirmation', 'packing', 'between chunks'] as const)(
    'rejects a changed owner during %s without granting access to the next account', async phase => {
      let owner = 'first';
      const change = (at: typeof phase) => { if (phase === at) owner = 'second'; };
      const describeSkills = vi.fn(async (names: readonly string[]) => {
        change('description');
        return [...names];
      });
      const confirm = vi.fn(async () => {
        change('confirmation');
        return true;
      });
      const packSkill = vi.fn(async () => {
        change('packing');
        const buffer = Buffer.alloc(750 * 1024, 42);
        return { buffer, sha256: createHash('sha256').update(buffer).digest('hex') };
      });
      const unused = vi.fn(async (): Promise<never> => { throw new Error('unexpected privileged operation'); });
      const handle = createSetupTransferSource({
        ownerKey: () => owner,
        requesterName: async () => { change('lookup'); return 'Test device'; },
        describeSkills, confirm, packSkill,
        describeSecrets: unused, describeSshHosts: unused, collectSecrets: unused, authorizeSsh: unused,
        sshKeyFingerprint: () => { throw new Error('unexpected SSH operation'); },
      });
      const start = requestSetupTransfer({
        randomId: () => 'request-0001',
        invoke: async (_id, request) => {
          const result = await handle(request, 'receiver');
          if (request.action === 'skill-chunk' && request.chunkIndex === 0) change('between chunks');
          return result;
        },
      }, { deviceId: 'source', secrets: null, ssh: null, skills: ['test-skill'], onCode: () => {} });
      if (phase === 'packing' || phase === 'between chunks') {
        const ready = await start;
        await expect(ready.fetchSkillArchive!('test-skill')).rejects.toThrow('SETUP_SOURCE_UNAVAILABLE');
        owner = 'first';
        await expect(ready.fetchSkillArchive!('test-skill')).rejects.toThrow('SETUP_TRANSFER_DECLINED');
        expect(packSkill).toHaveBeenCalledOnce();
      } else {
        await expect(start).rejects.toThrow('SETUP_SOURCE_UNAVAILABLE');
        expect(packSkill).not.toHaveBeenCalled();
      }
      expect(describeSkills).toHaveBeenCalledTimes(phase === 'lookup' ? 0 : 1);
      expect(confirm).toHaveBeenCalledTimes(phase === 'lookup' || phase === 'description' ? 0 : 1);
      expect(unused).not.toHaveBeenCalled();
    },
  );
});
