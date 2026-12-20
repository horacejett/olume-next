import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { MeetingService } from '../service.js';
import { checkSelection, MAX_BYTES } from '../audio.js';
import { fixture, gate, wav } from './fixture';

describe('会议归档：真实隔离 Library + 媒体宿主桩', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  let service: MeetingService;
  const input = () => ({ name: '会议.wav', bytes: wav(), duration: 1 });
  const signal = () => new AbortController().signal;
  beforeEach(async () => {
    f = await fixture();
    service = new MeetingService(f.host);
  });
  afterEach(async () => {
    await f.close();
  });

  it('导入后重建逻辑页和 Library 会话，仍可读取元数据和播放字节，源文件不变', async () => {
    const source = path.join(f.root, 'original.wav');
    await writeFile(source, new Uint8Array(wav()));
    const before = await readFile(source);
    const { meeting } = await service.importAudio(input(), signal());
    expect(meeting).toMatchObject({
      state: 'ready',
      originalName: '会议.wav',
      duration: 1,
      ext: '.wav',
    });
    await f.slot.disposeAll();
    service = new MeetingService(f.host);
    expect(await service.list()).toEqual([meeting]);
    expect(await f.readMedia(meeting.hash + meeting.ext)).toEqual(before);
    await service.delete(meeting.hash);
    expect(await readFile(source)).toEqual(before);
    expect(await service.list()).toEqual([]);
    expect(f.owned.size).toBe(0);
  });

  it('重复和并发选择同内容，只归档一次，不增加引用或改名', async () => {
    const [first, second] = await Promise.all([
      service.importAudio(input(), signal()),
      service.importAudio({ ...input(), name: 'renamed.wav' }, signal()),
    ]);
    expect(second).toEqual({ meeting: first.meeting, duplicate: true });
    expect(await service.list()).toHaveLength(1);
    expect(f.control.deposits).toBe(1);
    expect(f.owned.size).toBe(1);
  });

  it('重命名只更新标题，重复导入与重启均保留已保存名称', async () => {
    const { meeting } = await service.importAudio(input(), signal());
    await expect(service.rename(meeting.hash, '  ')).rejects.toThrow('invalidTitle');
    await expect(service.rename(meeting.hash, '字'.repeat(201))).rejects.toThrow('invalidTitle');
    await service.rename(meeting.hash, '  周会纪要  ');
    const renamed = { ...meeting, title: '周会纪要' };
    expect(await service.importAudio(input(), signal())).toEqual({
      meeting: renamed,
      duplicate: true,
    });
    expect(f.control.deposits).toBe(1);
    await f.slot.disposeAll();
    service = new MeetingService(f.host);
    expect(await service.detail(meeting.hash)).toEqual(renamed);
    await service.delete(meeting.hash);
    await expect(service.rename(meeting.hash, '不存在')).rejects.toThrow('invalidRequest');
    expect(await service.list()).toEqual([]);
  });

  it('跨归档分页搜索，对 Unicode 标题忽略大小写并按结果分页', async () => {
    const { meeting } = await service.importAudio(input(), signal());
    const rows = [
      { hash: meeting.hash, title: 'Équipe 完成', createdAt: 1 },
      ...Array.from({ length: 130 }, (_, i) => ({
        hash: (i + 1).toString(16).padStart(64, '0'), title: `周例会 ${i}`, createdAt: 2 + i,
      })),
    ];
    await service.rename(meeting.hash, rows[0].title);
    await service.sql('UPDATE meetings SET createdAt = ? WHERE hash = ?', [1, meeting.hash]);
    for (const row of rows.slice(1)) {
      await service.sql(
        'INSERT INTO meetings (hash, title, originalName, bytes, duration, createdAt, ext, state) VALUES (?, ?, ?, 1, 1, ?, ?, ?)',
        [row.hash, row.title, 'test.wav', row.createdAt, '.wav', 'ready'],
      );
    }
    expect(await service.list(0)).toHaveLength(50);
    expect(await service.list(0, ' équipe ')).toEqual([expect.objectContaining({ hash: meeting.hash })]);
    expect(await service.list(1, 'équipe')).toEqual([]);
    expect(await service.list(100, '周例会')).toHaveLength(30);
  });

  it('取消选择后的导入，在持久化前不创建记录或副本', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(service.importAudio(input(), controller.signal)).rejects.toThrow('cancelled');
    expect(await service.list()).toEqual([]);
    expect(f.control.deposits).toBe(0);
  });

  it('寄存在途取消，等宿主完成后释放引用并删除记录', async () => {
    const held = gate();
    f.control.beforeDeposit = held.block;
    const controller = new AbortController();
    const pending = service.importAudio(input(), controller.signal);
    const rejected = expect(pending).rejects.toThrow('cancelled');
    await held.entered;
    controller.abort();
    held.release();
    await rejected;
    expect(await service.list()).toEqual([]);
    expect(f.owned.size).toBe(0);
  });

  it('取消清理失败时保留删除墓碑，重启后可以继续，不能虚报取消成功', async () => {
    const held = gate();
    f.control.beforeDeposit = held.block;
    f.control.failRelease = true;
    const controller = new AbortController();
    const pending = service.importAudio(input(), controller.signal);
    const rejected = expect(pending).rejects.toThrow('deletePending');
    await held.entered;
    controller.abort();
    held.release();
    await rejected;
    service = new MeetingService(f.host);
    const [record] = await service.list();
    expect(record.state).toBe('deleting');
    f.control.failRelease = false;
    await service.delete(record.hash);
    expect(await service.list()).toEqual([]);
    expect(f.owned.size).toBe(0);
  });

  it('损坏、空白、不支持格式、无效时长和超限输入不能进入媒体仓', async () => {
    const corrupt = wav();
    new DataView(corrupt).setUint32(40, 99999999, true);
    for (const invalid of [
      { ...input(), bytes: corrupt },
      { ...input(), bytes: new ArrayBuffer(0) },
      { ...input(), name: 'text.txt' },
      { ...input(), duration: Infinity },
    ])
      await expect(service.importAudio(invalid, signal())).rejects.toThrow();
    expect(() => checkSelection('big.wav', MAX_BYTES + 1)).toThrow('tooLarge');
    expect(await service.list()).toEqual([]);
    expect(f.control.deposits).toBe(0);
  });

  it('记录预写失败不寄存；媒体提交后写入失败保留可恢复记录', async () => {
    f.control.failWrite = (request) => String(request.sql).startsWith('INSERT');
    await expect(service.importAudio(input(), signal())).rejects.toThrow('storageError');
    expect(f.owned.size).toBe(0);
    f.control.failWrite = (request) => String(request.sql).startsWith('UPDATE meetings SET ext');
    await expect(service.importAudio(input(), signal())).rejects.toThrow('storageError');
    expect((await service.list())[0].state).toBe('pending');
    expect(f.owned.size).toBe(1);
    await f.slot.disposeAll();
    service = new MeetingService(f.host);
    f.control.failWrite = () => false;
    const result = await service.importAudio(input(), signal());
    expect(result.meeting.state).toBe('ready');
    expect(await service.list()).toHaveLength(1);
    expect(f.owned.size).toBe(1);
  });

  it('寄存拒绝和回执丢失保留 pending，相同文件可恢复', async () => {
    f.control.failDeposit = true;
    await expect(service.importAudio(input(), signal())).rejects.toThrow('depositError');
    f.control.failDeposit = false;
    const send = f.host.send;
    f.host.send = async (request) => {
      await send(request);
      throw new Error('reply lost');
    };
    await expect(service.importAudio(input(), signal())).rejects.toThrow('importInterrupted');
    expect((await service.list())[0].state).toBe('pending');
    expect(f.owned.size).toBe(1);
    f.host.send = send;
    service = new MeetingService(f.host);
    expect((await service.importAudio(input(), signal())).meeting.state).toBe('ready');
    expect(f.owned.size).toBe(1);
  });

  it('删除释放失败与记录删除失败均可跨重启重试，其他引用保留', async () => {
    const { meeting } = await service.importAudio(input(), signal());
    f.otherOwner.add(meeting.hash);
    f.control.failRelease = true;
    await expect(service.delete(meeting.hash)).rejects.toThrow('deletePending');
    await expect(service.importAudio(input(), signal())).rejects.toThrow('deletePending');
    f.control.failRelease = false;
    f.control.failWrite = (request) => String(request.sql).startsWith('DELETE');
    await expect(service.delete(meeting.hash)).rejects.toThrow('storageError');
    expect(f.owned.size).toBe(0);
    expect(f.otherOwner.has(meeting.hash)).toBe(true);
    await f.slot.disposeAll();
    service = new MeetingService(f.host);
    f.control.failWrite = () => false;
    await service.delete(meeting.hash);
    await service.delete(meeting.hash);
    expect(await service.list()).toEqual([]);
    expect(f.otherOwner.has(meeting.hash)).toBe(true);
  });

  it('库不可用时拒绝读取，恢复访问后不丢失已有记录', async () => {
    const { meeting } = await service.importAudio(input(), signal());
    f.control.unavailable = true;
    service = new MeetingService(f.host);
    await expect(service.list()).rejects.toThrow('storageError');
    f.control.unavailable = false;
    expect(await service.list()).toEqual([meeting]);
  });
});
