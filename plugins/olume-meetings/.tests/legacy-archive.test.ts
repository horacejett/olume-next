import { describe, expect, it } from 'vitest';
import { openLegacyArchive } from '../legacy-archive.js';

function file(path: string, content: object | string) {
  return Object.assign(
    new File([typeof content === 'string' ? content : JSON.stringify(content)], path.split('/').at(-1)!),
    { webkitRelativePath: `meetings/${path}` },
  );
}

const indexed = (...ids: string[]) => file('index.json', { version: 1, meetings: ids.map((id) => ({ id })) });
const meeting = (id: string) => ({
  id,
  title: '交接会议',
  createdAt: 1720000000000,
  durationMs: 3200,
  transcript: [{ text: '请移交资料。', startMs: 261, endMs: 2331, speakerId: '1', speakerName: '自动命名' }],
  speakerNames: { '1': '陈工' },
  summary: {
    overview: '讨论交接。',
    keyPoints: ['检查清单'],
    decisions: ['保留原件'],
    topics: ['资料'],
    actionItems: [{ id: 'task-1', text: '分发记录', completed: true, assignee: '陈工', dueDate: '2026-12-15' }],
    generatedAt: 1720000003230,
    modelId: 'gpt-4.1-mini',
    templateId: 'decision',
    language: 'zh-CN',
  },
});

describe('旧版会议归档', () => {
  it('保留旧录音文件和完整的文字归档', async () => {
    const audio = file('old-1/recording.wav', 'audio');
    const archive = await openLegacyArchive([indexed('old-1'), file('old-1/meeting.json', {
      ...meeting('old-1'), recordingFileName: 'recording.wav',
    }), audio]);
    const result = await archive.read('old-1');
    expect(result.recording).toBe(audio);
    expect(result.meeting).toMatchObject({
      id: 'old-1', title: '交接会议', createdAt: 1720000000000, durationMs: 3200,
      transcript: { text: '请移交资料。', segments: [{ startMs: 261, endMs: 2331, speaker: '1' }] },
      speakers: { '1': '陈工' },
      summary: { template: 'decision', actionItems: [meeting('old-1').summary.actionItems[0]] },
    });
  });

  it('支持原本未留录音的会议，区分归档缺失的录音', async () => {
    const archive = await openLegacyArchive([indexed('notes', 'missing'),
      file('notes/meeting.json', meeting('notes')),
      file('missing/meeting.json', { ...meeting('missing'), recordingFileName: 'recording.mp3' }),
    ]);
    await expect(archive.read('notes')).resolves.toMatchObject({ recording: undefined, meeting: { id: 'notes' } });
    await expect(archive.read('missing')).rejects.toThrow('legacyRecordingMissing');
  });

  it('拒绝未索引条目、伪造身份和越界文件名', async () => {
    const archive = await openLegacyArchive([indexed('wrong', 'invalid'),
      file('wrong/meeting.json', meeting('other-id')),
      file('invalid/meeting.json', { ...meeting('invalid'), recordingFileName: '../other.wav' }),
      file('unindexed/meeting.json', meeting('unindexed')),
    ]);
    for (const id of ['wrong', 'invalid', 'unindexed']) {
      await expect(archive.read(id)).rejects.toThrow('legacyArchiveInvalid');
    }
    await expect(openLegacyArchive([indexed('../invalid')])).rejects.toThrow('legacyArchiveInvalid');
  });

  it('拒绝跨目录和重复索引，避免按遍历顺序覆盖', async () => {
    await expect(openLegacyArchive([indexed('old', 'old')])).rejects.toThrow('legacyArchiveInvalid');
    await expect(openLegacyArchive([indexed(), indexed()])).rejects.toThrow('legacyArchiveInvalid');
    await expect(openLegacyArchive([indexed(), file('../extra', 'invalid')])).rejects.toThrow('legacyArchiveInvalid');
  });
});
