import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingService } from '../service.js';
import { asrConfig, asrFixture } from './asr-fixture';
import { gate, wav } from './fixture';

const fixtures: Awaited<ReturnType<typeof asrFixture>>[] = [];
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
});
const options = { template: 'project-sync', language: 'zh-CN', instruction: '保留日期' };

async function setup() {
  const fixture = await asrFixture();
  fixtures.push(fixture);
  const service = new MeetingService(fixture.host);
  const { meeting } = await service.importAudio(
    { name: 'synthetic.wav', bytes: wav(), duration: 1 }, new AbortController().signal,
  );
  const original = fixture.host.send;
  const model = vi.fn<(request: Record<string, unknown>) => Promise<Record<string, unknown>>>(async () => ({
    ok: true, model: 'synthetic-oneshot', text: JSON.stringify({
      overview: 'A：说明进度', keyPoints: ['本周完成'], decisions: ['保持计划'],
      actionItems: [{ text: '确认验收', assignee: 'A', dueDate: '2026-12-12' }], topics: ['进度'],
    }),
  }));
  fixture.host.send = (request) => request.kind === 'oneshot_text' ? model(request) : original(request);
  return { fixture, service, model, hash: meeting.hash };
}

async function transcribe(service: MeetingService, hash: string) {
  await service.transcriptions.start(hash, asrConfig);
  await service.transcriptions.jobs.get(hash)?.done;
}

describe('旧版会议纪要和发言人工作流', () => {
  it('导入、转写、模型任务、纪要输出、改说话人和完成行动项，再打开后仍一致', async () => {
    const { fixture, service, model, hash } = await setup();
    await expect(service.summaries.start(hash, options)).rejects.toThrow('summaryNeedsTranscript');
    expect(model).not.toHaveBeenCalled();
    await transcribe(service, hash);
    await service.summaries.start(hash, options);
    await service.summaries.jobs.get(hash)?.done;
    expect(model).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'oneshot_text',
      prompt: expect.stringContaining('[0:00] A：合成转写结果'),
    }));
    const before = await service.detail(hash);
    expect(before?.summary).toMatchObject({
      template: 'project-sync', language: 'zh-CN', model: 'synthetic-oneshot',
      decisions: ['保持计划'], actionItems: [{ assignee: 'A', completed: false }],
    });
    const id = before!.summary!.actionItems[0].id;
    await service.summaries.renameSpeaker(hash, 'A', '周文');
    await service.summaries.setAction(hash, id, true);
    const reopened = await new MeetingService(fixture.host).detail(hash);
    expect(reopened).toMatchObject({
      speakers: { A: '周文' }, transcription: { transcript: { segments: [{ speaker: 'A' }] } },
      summary: { overview: '周文：说明进度', actionItems: [{ assignee: '周文', completed: true }] },
    });
    expect(model).toHaveBeenCalledTimes(1);
  });

  it('超长稿件在宿主预算内分段，全稿两端进入模型且完成统一纪要', async () => {
    const { fixture, service, model, hash } = await setup();
    fixture.asr.body = { text: '稿件开头\n' + '中段内容'.repeat(10_000) + '\n稿件结尾' };
    await transcribe(service, hash);
    await service.summaries.start(hash, options);
    await service.summaries.jobs.get(hash)?.done;
    const prompts = model.mock.calls.map(([request]) => String(request.prompt));
    expect(prompts.length).toBeGreaterThan(2);
    expect(prompts.every((prompt) => prompt.length <= 32_768)).toBe(true);
    expect(prompts.some((prompt) => prompt.includes('稿件开头'))).toBe(true);
    expect(prompts.some((prompt) => prompt.includes('稿件结尾'))).toBe(true);
    expect(prompts.at(-1)).toContain('分段纪要');
    expect((await service.detail(hash))?.summary?.overview).toBe('A：说明进度');
  });

  it('删除期间的迟到总结无法恢复记录或串到后续导入', async () => {
    const { service, model, hash } = await setup();
    await transcribe(service, hash);
    const held = gate();
    model.mockImplementationOnce(async () => {
      await held.block();
      return { ok: true, text: '迟到纪要' };
    });
    await service.summaries.start(hash, options);
    await held.entered;
    const pending = service.summaries.jobs.get(hash)?.done;
    await service.delete(hash);
    held.release();
    await pending;
    expect(await service.detail(hash)).toBeUndefined();
    expect(await service.summaries.get(hash)).toBeUndefined();
  });
});
