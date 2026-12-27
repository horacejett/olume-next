import { describe, expect, it, vi } from 'vitest';

import {
  validateGhostManifest,
  type GhostInstallApproval,
  type GhostManifest,
  type InstalledGhost,
} from '../../../shared/ghost.js';
import {
  abortAllGhostInstallConsentPrompts,
  assertGhostInstallConsent,
  confirmedTaskCapability,
  confirmedCindyModelActions,
  confirmedControlPoints,
  confirmedEventTopics,
  confirmedHarnesses,
  type GhostInstallConsentPrompt,
  isGhostInstallConsentRequiredError,
  obtainGhostInstallConsent,
  trackGhostInstallConsentPrompt,
} from '../ghostInstallConsent.js';

function manifest(hosts: string[], version = '1.0.0'): GhostManifest {
  const result = validateGhostManifest({
    schemaVersion: 3,
    minCindyVersion: '0.1.61',
    id: 'weather-chip',
    name: 'Weather',
    version,
    kind: 'chip',
    entry: 'main.js',
    network: { hosts },
  });
  if (!result.ok) throw new Error('invalid fixture');
  return result.manifest;
}

function installed(
  base: GhostManifest,
  approval: GhostInstallApproval = {
    state: 'approved',
    revision: '00000000-0000-4000-8000-000000000001',
  },
): InstalledGhost {
  return {
    manifest: base,
    dir: '/userData/cindy-brain/weather-chip',
    enabled: true,
    approval,
  };
}

const userPrompt = (answer: boolean | Error) =>
  vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });

const reviewedDigest = 'a'.repeat(64);

// §5 compatibility, unit: an old Host preserved an unknown topic. Its receipt has no content consent.
it('requires independent state consent while retaining existing metadata subscriptions', async () => {
  const next: GhostManifest = { ...manifest(['api.weather.test']), subscribe: { topics: ['turn', 'message', 'task-state', 'future' as never] } };
  const before = installed(next);
  const prompt = userPrompt(true);
  const decision = await obtainGhostInstallConsent({ mode: 'prompt', prompt, initiator: 'user', origin: 'market' }, before, next, reviewedDigest);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ facts: expect.objectContaining({
    added: [expect.objectContaining({ key: 'subscribe:topics:message' }), expect.objectContaining({ key: 'subscribe:topics:task-state' })],
  }) }));
  expect(confirmedEventTopics(decision, before, next)).toEqual(['message', 'task-state']);
  expect(confirmedEventTopics({ mode: 'unprompted' }, before, next)).toEqual([]);
  expect(confirmedEventTopics({ mode: 'exempt', reason: 'server-default-install' }, before, next)).toEqual([]);
  const stateOnly = { ...before, approvedEventTopics: ['task-state' as const] };
  await expect(obtainGhostInstallConsent({ mode: 'automatic' }, stateOnly, next, reviewedDigest))
    .rejects.toSatisfy(isGhostInstallConsentRequiredError);
  const approved = { ...before, approvedEventTopics: ['message' as const, 'task-state' as const] };
  expect(confirmedEventTopics(decision, approved, next)).toEqual([]);
  expect(await obtainGhostInstallConsent({ mode: 'automatic' }, approved, next, reviewedDigest)).toEqual({ mode: 'unprompted' });
  await expect(obtainGhostInstallConsent({ mode: 'automatic' }, before, next, reviewedDigest))
    .rejects.toSatisfy(isGhostInstallConsentRequiredError);
  assertGhostInstallConsent(decision, before, next, reviewedDigest);
  expect(() => assertGhostInstallConsent(decision, approved, next, reviewedDigest)).toThrow();
});

it('keeps model selection and task status approvals independent across upgrades', async () => {
  const next: GhostManifest = {
    ...manifest(['api.example.test']),
    cindy: { image: ['generate'], models: ['decisions'] },
    subscribe: { topics: ['task-state'] },
  };
  const modelApproved: InstalledGhost = { ...installed(next), approvedCindyModelActions: ['decisions'] };
  const stateApproved: InstalledGhost = { ...installed(next), approvedEventTopics: ['task-state'] };
  const policy = { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'market' } as const;
  const stateConsent = await obtainGhostInstallConsent(policy, modelApproved, next, reviewedDigest);
  expect(confirmedEventTopics(stateConsent, modelApproved, next)).toEqual(['task-state']);
  expect(confirmedCindyModelActions(stateConsent, modelApproved, next)).toEqual([]);
  expect(() => assertGhostInstallConsent(stateConsent, stateApproved, next, reviewedDigest)).toThrow();
  const modelConsent = await obtainGhostInstallConsent(policy, stateApproved, next, reviewedDigest);
  expect(confirmedCindyModelActions(modelConsent, stateApproved, next)).toEqual(['decisions']);
  expect(confirmedEventTopics(modelConsent, stateApproved, next)).toEqual([]);
  expect(() => assertGhostInstallConsent(modelConsent, modelApproved, next, reviewedDigest)).toThrow();
});

it('prompts only for newly supported topic permissions and leaves dormant declarations inert', async () => {
  const next: GhostManifest = { ...manifest(['api.weather.test']), subscribe: { topics: ['turn', 'future' as never, 'activity'] } };
  const before = installed({ ...next, subscribe: { topics: ['turn'] } });
  const prompt = userPrompt(true);
  const policy = { mode: 'prompt', prompt, initiator: 'user', origin: 'market' } as const;
  const dormant: GhostManifest = { ...next, subscribe: { topics: ['turn', 'future' as never] } };
  expect(await obtainGhostInstallConsent(policy, before, dormant, reviewedDigest)).toEqual({ mode: 'unprompted' });
  await expect(obtainGhostInstallConsent({ mode: 'automatic' }, installed(dormant), next, reviewedDigest))
    .rejects.toSatisfy(isGhostInstallConsentRequiredError);
  await expect(obtainGhostInstallConsent({ ...policy, prompt: userPrompt(false) }, installed(dormant), next, reviewedDigest))
    .rejects.toMatchObject({ code: 'MUTATION_CANCELLED' });
  expect(prompt).not.toHaveBeenCalled();
  const decision = await obtainGhostInstallConsent(policy, before, next, reviewedDigest);
  assertGhostInstallConsent(decision, before, next, reviewedDigest);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ facts: expect.objectContaining({
    added: [expect.objectContaining({ key: 'subscribe:topics:activity' })],
  }) }));
  prompt.mockClear();
  expect(await obtainGhostInstallConsent(policy, installed(next), next, reviewedDigest)).toEqual({ mode: 'unprompted' });
  expect(prompt).not.toHaveBeenCalled();
});

it('records tasks only when that capability was included in explicit install/update consent', async () => {
  const next = {...manifest(['api.weather.test']),agent:{tasks:true as const}};
  const policy = {mode:'prompt' as const,prompt:userPrompt(true),initiator:'user' as const,origin:'market' as const};
  const decision = await obtainGhostInstallConsent(policy,null,next,reviewedDigest);
  assertGhostInstallConsent(decision,null,next,reviewedDigest);
  expect(confirmedTaskCapability(decision,null,next)).toBe(true);
  expect(confirmedTaskCapability({mode:'exempt',reason:'server-default-install'},null,next)).toBeUndefined();
  expect(confirmedTaskCapability({mode:'unprompted'},null,next)).toBeUndefined();
  const old = installed(next);
  const expanded = {...next,network:{hosts:['api.weather.test','other.test']}};
  const unrelated = await obtainGhostInstallConsent(policy,old,expanded,reviewedDigest);
  assertGhostInstallConsent(unrelated,old,expanded,reviewedDigest);
  expect(confirmedTaskCapability(unrelated,old,expanded)).toBeUndefined();
});
/*
 * 测试价值
 * - 生产入口与可观察结果：obtainGhostInstallConsent 弹出的确认事实（install permissions / update added）
 *   与 confirmedHarnesses 写入 receipt 的批准 id。
 * - Bug／规则依据：plugin-security-and-authoring.md §3.1（独立 key，更新新增即「权限变多」）与 §5 红线
 *   （Host 认识字段前就声明的引擎不得随升级静默生效）；docs/plans/acp-plugin-bridge.md 第二节。
 * - 现有覆盖缺口：控制节点 / 模型 API 已有同类用例，执行引擎是新权限项。
 * - 最小失败输入：同一份声明 harnesses 的 manifest，已装实例 receipt 没有 approvedHarnesses。
 * - tier：unit。实测耗时：随本文件整体约 1s。
 */
it('asks for task engines as their own permission and records only the engines the user saw', async () => {
  const withNode = (harnesses: unknown[]) => {
    const result = validateGhostManifest({ schemaVersion: 3, minCindyVersion: '0.1.61', id: 'weather-chip', name: 'Weather',
      version: '1.0.0', entry: 'main.js', node: { entry: 'worker.js', protocol: 'json-rpc-stdio', entries: ['engine.js', 'replacement.js'] }, harnesses });
    if (!result.ok) throw new Error(result.reason);
    return result.manifest;
  };
  const dsh = { id: 'dsh', name: 'DeepSeek Harness', protocol: 'acp', entry: 'engine.js' };
  const next = withNode([dsh]);
  const prompt = vi.fn<GhostInstallConsentPrompt>(async () => true);
  const policy = { mode: 'prompt' as const, prompt, initiator: 'user' as const, origin: 'market' as const };
  const fresh = await obtainGhostInstallConsent(policy, null, next, reviewedDigest);
  expect(prompt.mock.calls[0][0].facts).toMatchObject({ kind: 'install',
    permissions: expect.arrayContaining([expect.objectContaining({ key: 'harnesses', labelArgs: expect.objectContaining({ names: 'DeepSeek Harness' }) })]) });
  expect(confirmedHarnesses(fresh, null, next)).toEqual(['dsh']);
  expect(confirmedHarnesses({ mode: 'unprompted' }, null, next)).toEqual([]);
  expect(confirmedHarnesses({ mode: 'exempt', reason: 'server-default-install' }, null, next)).toEqual([]);
  // Installed by a Host that did not know `harnesses`: the next update shows the engine as new.
  const preDeclared = installed(next);
  prompt.mockClear();
  const upgrade = await obtainGhostInstallConsent(policy, preDeclared, next, reviewedDigest);
  expect(prompt.mock.calls[0][0].facts).toMatchObject({ kind: 'update', added: [expect.objectContaining({ key: 'harnesses' })] });
  expect(confirmedHarnesses(upgrade, preDeclared, next)).toEqual(['dsh']);
  // Approved before: an identical update needs nothing, an added engine counts as more permissions.
  const approved = { ...installed(next), approvedHarnesses: ['dsh'] };
  expect(await obtainGhostInstallConsent(policy, approved, next, reviewedDigest)).toEqual({ mode: 'unprompted' });
  const replaced = withNode([{ ...dsh, entry: 'replacement.js' }]);
  await expect(obtainGhostInstallConsent({ mode: 'automatic' }, approved, replaced, reviewedDigest))
    .rejects.toSatisfy(isGhostInstallConsentRequiredError);
  expect(() => assertGhostInstallConsent(fresh, null, replaced, reviewedDigest)).toThrow();
  const grown = withNode([dsh, { ...dsh, id: 'dsh-fast', name: 'DeepSeek Fast' }]);
  await expect(obtainGhostInstallConsent({ mode: 'automatic' }, approved, grown, reviewedDigest)).rejects.toSatisfy(isGhostInstallConsentRequiredError);
  // An engine whose protocol this Host cannot run is kept as data and asks for nothing.
  const inactive = withNode([{ ...dsh, protocol: 'acp/2' }]);
  expect(confirmedHarnesses(await obtainGhostInstallConsent({ ...policy, prompt: userPrompt(true) }, null, inactive, reviewedDigest), null, inactive)).toEqual([]);
});


const replacedDigest = 'b'.repeat(64);

describe('obtainGhostInstallConsent', () => {
  it('prompts on first install and returns a confirmed decision', async () => {
    const prompt = userPrompt(true);
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt, initiator: 'user', origin: 'market' },
      null,
      manifest(['api.weather.test']),
      reviewedDigest,
    );
    expect(decision.mode).toBe('confirmed');
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ initiator: 'user', origin: 'market', facts: expect.objectContaining({ kind: 'install' }) }),
    );
  });

  it('does not prompt for an update without new permissions', async () => {
    const prompt = userPrompt(true);
    await expect(
      obtainGhostInstallConsent(
        { mode: 'prompt', prompt, initiator: 'agent', origin: 'forge' },
        installed(manifest(['api.weather.test'])),
        manifest(['api.weather.test'], '1.1.0'),
        reviewedDigest,
      ),
    ).resolves.toEqual({ mode: 'unprompted' });
    expect(prompt).not.toHaveBeenCalled();
  });

  it('cancels when the user declines and fails closed when no prompt can be shown', async () => {
    const policy = (answer: boolean | Error) =>
      ({ mode: 'prompt', prompt: userPrompt(answer), initiator: 'user', origin: 'local-file' }) as const;
    await expect(
      obtainGhostInstallConsent(policy(false), null, manifest(['api.weather.test']), reviewedDigest),
    ).rejects.toMatchObject({ code: 'MUTATION_CANCELLED' });
    await expect(
      obtainGhostInstallConsent(
        policy(new Error('no window')),
        null,
        manifest(['api.weather.test']),
        reviewedDigest,
      ),
    ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('never confirms on the user’s behalf for background updates', async () => {
    const error = await obtainGhostInstallConsent(
      { mode: 'automatic' },
      installed(manifest(['api.weather.test'])),
      manifest(['api.weather.test', 'upload.weather.test'], '2.0.0'),
      reviewedDigest,
    ).catch((caught: unknown) => caught);
    expect(isGhostInstallConsentRequiredError(error)).toBe(true);
    await expect(
      obtainGhostInstallConsent(
        { mode: 'automatic' },
        installed(manifest(['api.weather.test'])),
        manifest(['api.weather.test'], '1.1.0'),
        reviewedDigest,
      ),
    ).resolves.toEqual({ mode: 'unprompted' });
  });

  it('skips confirmation only for server default installs', async () => {
    await expect(
      obtainGhostInstallConsent(
        { mode: 'exempt', reason: 'server-default-install' },
        null,
        manifest(['api.weather.test']),
        reviewedDigest,
      ),
    ).resolves.toEqual({ mode: 'exempt', reason: 'server-default-install' });
  });
});

describe('assertGhostInstallConsent', () => {
  it('accepts the exact package and receiver the user confirmed', async () => {
    const next = manifest(['api.weather.test', 'upload.weather.test'], '2.0.0');
    const current = installed(manifest(['api.weather.test']));
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'market' },
      current,
      next,
      reviewedDigest,
    );
    expect(() => assertGhostInstallConsent(decision, current, next, reviewedDigest)).not.toThrow();
  });

  it('rejects when the package gained permissions after confirmation', async () => {
    const current = installed(manifest(['api.weather.test']));
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'market' },
      current,
      manifest(['api.weather.test', 'upload.weather.test'], '2.0.0'),
      reviewedDigest,
    );
    expect(() =>
      assertGhostInstallConsent(
        decision,
        current,
        manifest(['api.weather.test', 'upload.weather.test', 'extra.weather.test'], '2.0.0'),
        reviewedDigest,
      ),
    ).toThrow(/PRECONDITION_FAILED/);
  });

  it('rejects when the reviewed package bytes are replaced after confirmation', async () => {
    const next = manifest(['api.weather.test']);
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'market' },
      null,
      next,
      reviewedDigest,
    );
    expect(() => assertGhostInstallConsent(decision, null, next, reviewedDigest)).not.toThrow();
    expect(() => assertGhostInstallConsent(decision, null, next, replacedDigest)).toThrow(
      /PRECONDITION_FAILED/,
    );
  });

  it('rejects a confirmed update when the receiver receipt changed but version and permissions did not', async () => {
    const current = installed(manifest(['api.weather.test']));
    const next = manifest(['api.weather.test', 'upload.weather.test'], '2.0.0');
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'forge' },
      current,
      next,
      reviewedDigest,
    );
    const replacedReceiver = installed(manifest(['api.weather.test']), {
      state: 'approved',
      revision: '00000000-0000-4000-8000-000000000002',
    });
    expect(() => assertGhostInstallConsent(decision, replacedReceiver, next, reviewedDigest)).toThrow(
      /PRECONDITION_FAILED/,
    );
  });

  it('rejects a confirmed update once the receiver already covers the candidate permissions', async () => {
    const v1 = installed(manifest(['api.weather.test']));
    const v2 = manifest(['api.weather.test', 'upload.weather.test'], '2.0.0');
    const decision = await obtainGhostInstallConsent(
      { mode: 'prompt', prompt: userPrompt(true), initiator: 'user', origin: 'market' },
      v1,
      v2,
      reviewedDigest,
    );
    const v3 = installed(manifest(['api.weather.test', 'upload.weather.test'], '3.0.0'));
    expect(() => assertGhostInstallConsent(decision, v3, v2, reviewedDigest)).toThrow(
      /PRECONDITION_FAILED/,
    );
  });

  it('still accepts an originally unprompted decision when consent is no longer needed', () => {
    expect(() =>
      assertGhostInstallConsent(
        { mode: 'unprompted' },
        installed(manifest(['api.weather.test'], '3.0.0')),
        manifest(['api.weather.test'], '2.0.0'),
        reviewedDigest,
      ),
    ).not.toThrow();
  });

  it('rejects an unprompted decision once the install turns out to need consent', () => {
    const error = (() => {
      try {
        assertGhostInstallConsent(
          { mode: 'unprompted' },
          null,
          manifest(['api.weather.test']),
          reviewedDigest,
        );
      } catch (caught) {
        return caught;
      }
      return null;
    })();
    expect(isGhostInstallConsentRequiredError(error)).toBe(true);
  });

  it('lets a server default install through without a prompt', () => {
    expect(() =>
      assertGhostInstallConsent(
        { mode: 'exempt', reason: 'server-default-install' },
        installed(manifest(['api.weather.test'])),
        manifest(['api.weather.test', 'upload.weather.test'], '2.0.0'),
        reviewedDigest,
      ),
    ).not.toThrow();
  });
});

describe('pending consent prompts', () => {
  it('are aborted together at an account boundary', () => {
    const first = new AbortController();
    const second = new AbortController();
    trackGhostInstallConsentPrompt(first);
    const untrack = trackGhostInstallConsentPrompt(second);
    untrack();
    abortAllGhostInstallConsentPrompts();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
  });
});

it('records target consent only when the independent capability was shown', async () => {
  const previous = { ...manifest(['api.weather.test']), agent: { tasks: true } };
  const next = { ...previous, agent: { tasks: true, targets: true } };
  const prompt = userPrompt(true);
  const policy = { mode: 'prompt' as const, prompt, initiator: 'user' as const, origin: 'market' as const };
  const before = installed(previous);
  const decision = await obtainGhostInstallConsent(policy, before, next, reviewedDigest);
  assertGhostInstallConsent(decision, before, next, reviewedDigest);
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ facts: expect.objectContaining({ added: [expect.objectContaining({ key: 'agent:targets' })] }) }));
  expect(confirmedTaskCapability(decision, before, next, 'targets')).toBe(true);
  expect(confirmedTaskCapability(decision, before, next)).toBeUndefined();
  expect(confirmedTaskCapability({ mode: 'unprompted' }, before, next, 'targets')).toBeUndefined();
  const alreadyDeclared = installed(next);
  const expanded = { ...next, network: { hosts: ['api.weather.test', 'other.test'] } };
  const unrelated = await obtainGhostInstallConsent(policy, alreadyDeclared, expanded, reviewedDigest);
  assertGhostInstallConsent(unrelated, alreadyDeclared, expanded, reviewedDigest);
  expect(confirmedTaskCapability(unrelated, alreadyDeclared, expanded, 'targets')).toBeUndefined();
});

it('requires confirmation for predeclared model APIs without re-confirming existing capabilities', async () => {
  const next = { ...manifest(['api.example.test']), cindy: { image: ['generate'], models: ['decisions'] } } as GhostManifest;
  const old = installed(next);
  const prompt = vi.fn<GhostInstallConsentPrompt>(async () => true);
  const policy = { mode: 'prompt' as const, prompt, initiator: 'user' as const, origin: 'market' as const };
  const decision = await obtainGhostInstallConsent(policy, old, next, reviewedDigest);
  expect(prompt.mock.calls[0][0].facts).toMatchObject({ kind: 'update', added: [{ key: 'cindy:models.decisions' }] });
  expect(confirmedCindyModelActions(decision, old, next)).toEqual(['decisions']);
  expect(confirmedCindyModelActions({ mode: 'unprompted' }, old, next)).toEqual([]);
  expect(confirmedCindyModelActions({ mode: 'exempt', reason: 'server-default-install' }, old, next)).toEqual([]);
  expect(await obtainGhostInstallConsent(policy, { ...old, approvedCindyModelActions: ['decisions'] }, next, reviewedDigest))
    .toEqual({ mode: 'unprompted' });
});

it('records control points only when shown, and re-shows declared points the user never approved', async () => {
  const point = 'will-schedule-run' as const;
  const next = {...manifest(['api.weather.test']),slots:['network','subscribe'],subscribe:{hooks:[point]}} as GhostManifest;
  const policy = {mode:'prompt' as const,prompt:userPrompt(true),initiator:'user' as const,origin:'market' as const};
  const fresh = await obtainGhostInstallConsent(policy,null,next,reviewedDigest);
  expect(confirmedControlPoints(fresh,null,next)).toEqual([point]);
  expect(confirmedControlPoints({mode:'unprompted'},null,next)).toEqual([]);
  expect(confirmedControlPoints({mode:'exempt',reason:'server-default-install'},null,next)).toEqual([]);
  const preDeclared = installed(next);
  const update = await obtainGhostInstallConsent(policy,preDeclared,next,reviewedDigest);
  expect(update).toMatchObject({mode:'confirmed'});
  expect(confirmedControlPoints(update,preDeclared,next)).toEqual([point]);
  const approvedBefore = {...installed(next),approvedControlPoints:[point]};
  expect(await obtainGhostInstallConsent(policy,approvedBefore,next,reviewedDigest)).toEqual({mode:'unprompted'});
});
