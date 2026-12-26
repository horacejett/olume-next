import { Readable } from 'node:stream';
import type { IMHost } from '../../types.js';
import { runInScope } from '../moduleScope.js';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadFeishuSdk } from '../sdk.js';

beforeAll(async () => {
  await loadFeishuSdk();
});

const larkMocks = vi.hoisted(() => ({
  resource: vi.fn(),
  message: vi.fn(),
  request: vi.fn<(payload: Record<string, unknown>) => Promise<unknown>>(),
}));
const downloadMock = vi.hoisted(() => vi.fn());

vi.mock('@larksuiteoapi/node-sdk', () => ({
  Client: class {
    request = larkMocks.request;
    im = { v1: { message: { get: larkMocks.message }, messageResource: { get: larkMocks.resource } } };
  },
  Domain: { Feishu: 'feishu-domain', Lark: 'lark-domain' },
}));

vi.mock('../moduleScope.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../moduleScope.js')>()),
  getLog: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import * as outbound from '../outbound.js';
import { FeishuIM } from '../index.js';

function read(messageId = 'om_image') {
  return FeishuIM.prototype.readHistoryImages.call(
    { downloadMessageAttachments: downloadMock } as unknown as FeishuIM,
    messageId,
    'oc_chat',
    'omt_topic',
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  outbound.unbindClient();
  outbound.bindClient({ appId: 'cli_test', appSecret: 'secret', service: 'feishu' });
  larkMocks.request.mockResolvedValue({
    code: 0,
    data: {
      items: [
        {
          message_id: 'om_image',
          chat_id: 'oc_chat',
          thread_id: 'omt_topic',
          msg_type: 'image',
          body: { content: JSON.stringify({ image_key: 'img_key' }) },
        },
      ],
    },
  });
  downloadMock.mockResolvedValue({
    attachments: [{ url: 'olume-media://image' }],
    unsupported: [],
  });
});

describe('native message image lookup', () => {
  it('rejects malformed message identifiers before requesting any metadata', async () => {
    expect(await read('not-a-message')).toEqual([]);
    expect(larkMocks.request).not.toHaveBeenCalled();
  });

  it('hands the temporary cache cleanup to the active tool after download', async () => {
    const discard = vi.fn(async () => {});
    const onStaged = vi.fn();
    downloadMock.mockResolvedValueOnce({ attachments: [{ url: 'fixture:image' }], unsupported: [], discard });
    await FeishuIM.prototype.readHistoryImages.call(
      { downloadMessageAttachments: downloadMock } as unknown as FeishuIM,
      'om_image', 'oc_chat', 'omt_topic', () => true, onStaged,
    );
    expect(onStaged).toHaveBeenCalledExactlyOnceWith(discard);
    expect(discard).not.toHaveBeenCalled();
  });

  it('passes the exact resource owner to the existing downloader', async () => {
    expect(await read()).toEqual([{ url: 'olume-media://image' }]);
    expect(downloadMock).toHaveBeenCalledWith('om_image', [
      { kind: 'image', imageKey: 'img_key', messageId: 'om_image' },
    ], expect.any(Function));
  });

  it('expands cross-chat and nested merge_forward messages and downloads via outer messageId', async () => {
    larkMocks.request.mockResolvedValueOnce({
      code: 0,
      data: {
        items: [
          {
            message_id: 'om_bundle',
            chat_id: 'oc_chat',
            thread_id: 'omt_topic',
            msg_type: 'merge_forward',
            body: { content: 'Merged and Forwarded Message' },
          },
          {
            message_id: 'om_child_img',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'image',
            body: { content: JSON.stringify({ image_key: 'img_direct' }) },
          },
          {
            message_id: 'om_child_post',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'post',
            body: { content: JSON.stringify({ title: '报告', content: [[{ tag: 'img', image_key: 'img_post' }]] }) },
          },
          {
            message_id: 'om_nested',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'merge_forward',
            body: { content: 'Merged and Forwarded Message' },
          },
          {
            message_id: 'om_deep_img',
            upper_message_id: 'om_nested',
            chat_id: 'oc_third',
            msg_type: 'image',
            body: { content: JSON.stringify({ image_key: 'img_deep' }) },
          },
          {
            message_id: 'om_child_png_file',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'file',
            body: { content: JSON.stringify({ file_key: 'file_png', file_name: 'shot.png' }) },
          },
          {
            message_id: 'om_child_pdf_file',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'file',
            body: { content: JSON.stringify({ file_key: 'file_pdf', file_name: 'doc.pdf' }) },
          },
          {
            message_id: 'om_extra_img',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'image',
            body: { content: JSON.stringify({ image_key: 'img_5th_capped' }) },
          },
        ],
      },
    });

    expect(await read('om_bundle')).toEqual([{ url: 'olume-media://image' }]);
    expect(larkMocks.request).toHaveBeenCalledTimes(1);
    expect(downloadMock).toHaveBeenCalledWith('om_bundle', [
      { kind: 'image', imageKey: 'img_direct', messageId: 'om_bundle' },
      { kind: 'image', imageKey: 'img_post', messageId: 'om_bundle' },
      { kind: 'image', imageKey: 'img_deep', messageId: 'om_bundle' },
      { kind: 'file', fileKey: 'file_png', fileName: 'shot.png', messageId: 'om_bundle' },
    ], expect.any(Function));
  });

  it('fetches deeper nested merge_forward children when omitted and binds images to outer messageId', async () => {
    larkMocks.request
      .mockResolvedValueOnce({
        code: 0,
        data: {
          items: [
            {
              message_id: 'om_bundle',
              chat_id: 'oc_chat',
              thread_id: 'omt_topic',
              msg_type: 'merge_forward',
              body: { content: 'Merged and Forwarded Message' },
            },
            {
              message_id: 'om_nested',
              upper_message_id: 'om_bundle',
              chat_id: 'oc_other',
              msg_type: 'merge_forward',
              body: { content: 'Merged and Forwarded Message' },
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: {
          items: [
            { message_id: 'om_nested', chat_id: 'oc_other', msg_type: 'merge_forward' },
            {
              message_id: 'om_deep_img',
              upper_message_id: 'om_nested',
              chat_id: 'oc_other',
              msg_type: 'image',
              body: { content: JSON.stringify({ image_key: 'img_from_nested_fetch' }) },
            },
          ],
        },
      });

    expect(await read('om_bundle')).toEqual([{ url: 'olume-media://image' }]);
    expect(downloadMock).toHaveBeenCalledWith('om_bundle', [
      { kind: 'image', imageKey: 'img_from_nested_fetch', messageId: 'om_bundle' },
    ], expect.any(Function));
  });

  it('stops expanding un-inlined nested merge_forward envelopes once 4 matching images are collected', async () => {
    larkMocks.request.mockResolvedValueOnce({
      code: 0,
      data: {
        items: [
          {
            message_id: 'om_bundle',
            chat_id: 'oc_chat',
            thread_id: 'omt_topic',
            msg_type: 'merge_forward',
            body: { content: 'Merged and Forwarded Message' },
          },
          {
            message_id: 'om_pdf',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'file',
            body: { content: JSON.stringify({ file_key: 'file_pdf', file_name: 'doc.pdf' }) },
          },
          ...Array.from({ length: 4 }, (_, i) => ({
            message_id: `om_img_${i + 1}`,
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'image',
            body: { content: JSON.stringify({ image_key: `img_${i + 1}` }) },
          })),
          {
            message_id: 'om_trailing_nested',
            upper_message_id: 'om_bundle',
            chat_id: 'oc_other',
            msg_type: 'merge_forward',
            body: { content: 'Merged and Forwarded Message' },
          },
        ],
      },
    });

    expect(await read('om_bundle')).toEqual([{ url: 'olume-media://image' }]);
    expect(larkMocks.request).toHaveBeenCalledTimes(1);
    expect(downloadMock).toHaveBeenCalledWith(
      'om_bundle',
      Array.from({ length: 4 }, (_, i) => ({
        kind: 'image',
        imageKey: `img_${i + 1}`,
        messageId: 'om_bundle',
      })),
      expect.any(Function),
    );
  });

  it('stops both nested and outer reads when a fetched post fills the image limit', async () => {
    const imageKeys = ['img_1', 'img_2', 'img_3', 'img_4', 'img_extra'];
    const nested = (message_id: string, upper_message_id: string) => ({
      message_id, upper_message_id, msg_type: 'merge_forward', chat_id: 'oc_other',
    });
    larkMocks.request
      .mockResolvedValueOnce({ code: 0, data: { items: [
        { message_id: 'om_bundle', chat_id: 'oc_chat', thread_id: 'omt_topic', msg_type: 'merge_forward' },
        nested('om_first', 'om_bundle'),
        nested('om_outer_tail', 'om_bundle'),
      ] } })
      .mockResolvedValueOnce({ code: 0, data: { items: [
        {
          message_id: 'om_post', upper_message_id: 'om_first', msg_type: 'post',
          body: { content: JSON.stringify({ content: [imageKeys.map(image_key => ({ tag: 'img', image_key }))] }) },
        },
        nested('om_inner_tail', 'om_first'),
      ] } });

    await read('om_bundle');
    expect(larkMocks.request.mock.calls.map(([request]) => request.url)).toEqual([
      'open-apis/im/v1/messages/om_bundle',
      'open-apis/im/v1/messages/om_first',
    ]);
    expect(downloadMock).toHaveBeenCalledWith(
      'om_bundle',
      imageKeys.slice(0, 4).map(imageKey => ({ kind: 'image', imageKey, messageId: 'om_bundle' })),
      expect.any(Function),
    );
  });

  it.each([
    { chat_id: 'other', thread_id: 'omt_topic' },
    { chat_id: 'oc_chat', thread_id: '' },
    { chat_id: 'oc_chat', thread_id: 'omt_topic', deleted: true },
  ])('rejects inaccessible source %j before downloading', async (source) => {
    larkMocks.request.mockResolvedValueOnce({
      code: 0,
      data: {
        items: [
          {
            message_id: 'om_image',
            ...source,
            msg_type: 'image',
            body: { content: '{"image_key":"img"}' },
          },
        ],
      },
    });
    expect(await read()).toEqual([]);
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it('rejects inaccessible merge_forward envelope outside the requested chat/topic', async () => {
    larkMocks.request.mockResolvedValueOnce({
      code: 0,
      data: {
        items: [
          {
            message_id: 'om_bundle',
            chat_id: 'oc_chat',
            thread_id: '',
            msg_type: 'merge_forward',
            body: { content: 'Merged and Forwarded Message' },
          },
          {
            message_id: 'om_child',
            upper_message_id: 'om_bundle',
            msg_type: 'image',
            body: { content: '{"image_key":"img_child"}' },
          },
        ],
      },
    });
    expect(await read('om_bundle')).toEqual([]);
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it.each(['metadata', 'download'])('rejects connection replacement during %s', async (phase) => {
    if (phase === 'metadata') {
      larkMocks.request.mockImplementationOnce(async () => {
        outbound.forgetBoundAccount();
        return { code: 0, data: { items: [] } };
      });
    } else {
      downloadMock.mockImplementationOnce(async () => {
        outbound.forgetBoundAccount();
        return { attachments: [], unsupported: [] };
      });
    }
    await expect(read()).rejects.toThrow('HISTORY_CONNECTION_CHANGED');
  });
});

describe('话题视频从父消息到媒体缓存', () => {
  it.each(['正常接收', '获取元数据时切号', '缓存时撤销'])('%s', async phase => {
    const discard = vi.fn(async () => {});
    let generation = 0;
    let allowed = true;
    const cacheMedia = vi.fn(async () => {
      if (phase === '缓存时撤销') allowed = false;
      return { absPath: '/stage/clip.mp4', mimeType: 'video/mp4', url: 'fixture:video', discard };
    });
    const im = new FeishuIM({
      media: { cacheMedia },
      accountScope: { capture: () => generation, isCurrent: (value: unknown) => value === generation },
    } as unknown as IMHost, { ipc: false });
    runInScope(im.scope, () => outbound.bindClient({ appId: 'cli_topic', appSecret: 'fixture', service: 'feishu' }));
    const current = im.captureMessageAccess(() => allowed);
    larkMocks.message.mockImplementationOnce(async () => {
      if (phase === '获取元数据时切号') generation++;
      return { code: 0, data: { items: [{
        message_id: 'om_parent', chat_id: 'oc_chat', thread_id: 'omt_topic', msg_type: 'file',
        body: { content: JSON.stringify({ file_key: 'file_video', file_name: 'clip.MP4' }) },
      }] } };
    });
    const reply = await im.resolveTopicVideo('om_parent', 'oc_chat', 'omt_topic');
    if (phase === '获取元数据时切号') {
      expect(reply).toBeNull();
      expect(larkMocks.resource).not.toHaveBeenCalled();
      return;
    }
    larkMocks.resource.mockResolvedValueOnce({
      getReadableStream: () => Readable.from([Buffer.from('fixture')]),
      headers: { 'content-type': 'application/octet-stream' },
    });
    const pending = im.downloadMessageAttachments('om_parent', reply!.attachments!, current);
    if (phase === '缓存时撤销') {
      await expect(pending).rejects.toThrow('HISTORY_CONNECTION_CHANGED');
      expect(discard).toHaveBeenCalledTimes(1);
    } else {
      const result = await pending;
      expect(result.attachments).toMatchObject([{ originalName: 'clip.MP4', mimeType: 'video/mp4', url: 'fixture:video' }]);
      expect(discard).not.toHaveBeenCalled();
    }
    expect(larkMocks.resource).toHaveBeenCalledExactlyOnceWith({
      path: { message_id: 'om_parent', file_key: 'file_video' }, params: { type: 'file' },
    });
    expect(cacheMedia).toHaveBeenCalledTimes(1);
  });
});

describe('合并转发附件从消息解析到暂存', () => {
  const bundle = {
    message_id: 'om_bundle', chat_id: 'oc_chat', thread_id: 'omt_topic', msg_type: 'merge_forward',
  };
  const nested = {
    message_id: 'om_nested', upper_message_id: 'om_bundle', chat_id: 'oc_other', msg_type: 'merge_forward',
  };
  const image = {
    message_id: 'om_img', upper_message_id: 'om_nested', chat_id: 'oc_other', msg_type: 'image',
    body: { content: '{"image_key":"img_nested"}' },
  };
  const file = {
    message_id: 'om_file', upper_message_id: 'om_nested', chat_id: 'oc_other', msg_type: 'file',
    body: { content: '{"file_key":"file_nested","file_name":"report.pdf"}' },
  };
  const resource = (mime: string) => ({
    getReadableStream: () => Readable.from([Buffer.from('fixture')]),
    headers: { 'content-type': mime },
  });

  function fixture() {
    const discardImage = vi.fn(async () => {});
    const discardFile = vi.fn(async () => {});
    const cacheImage = vi.fn(async () => ({
      absPath: '/stage/image.png', mimeType: 'image/png', url: 'fixture:image', discard: discardImage,
    }));
    const stage = vi.fn(async () => ({ absPath: '/stage/report.pdf', discard: discardFile }));
    let generation = 0;
    const im = new FeishuIM({
      media: { cacheImage },
      files: { stage },
      accountScope: { capture: () => generation, isCurrent: (value: unknown) => value === generation },
    } as unknown as IMHost, { ipc: false });
    runInScope(im.scope, () => outbound.bindClient({ appId: 'cli_bound', appSecret: 'fixture', service: 'feishu' }));
    larkMocks.message
      .mockResolvedValueOnce({ code: 0, data: { items: [bundle, nested] } })
      .mockResolvedValueOnce({ code: 0, data: { items: [nested, image, file] } });
    const resolve = (current?: () => boolean) => runInScope(im.scope, () =>
      outbound.resolveReplyMessage('om_bundle', 'oc_chat', current));
    return { im, resolve, discardImage, discardFile, cacheImage, stage, switchLogin: () => { generation++; } };
  }

  it('桌面读取许可跨异步上下文仍绑定原 BOT 和原登录代次', async () => {
    const { im, switchLogin } = fixture();
    const current = im.captureMessageAccess();
    await Promise.resolve();
    expect(current()).toBe(true);
    switchLogin();
    expect(current()).toBe(false);
  });

  it('跨群嵌套的图片和 PDF 均按本群外层消息 ID 下载', async () => {
    const { im, resolve, cacheImage, stage } = fixture();
    const reply = await resolve();
    larkMocks.resource
      .mockResolvedValueOnce(resource('image/png'))
      .mockResolvedValueOnce(resource('application/pdf'));
    const result = await im.downloadMessageAttachments('om_bundle', reply!.attachments!);
    expect(result.attachments.map(item => item.kind)).toEqual(['image', 'file']);
    expect(larkMocks.resource.mock.calls.map(([args]) => args)).toEqual([
      { path: { message_id: 'om_bundle', file_key: 'img_nested' }, params: { type: 'image' } },
      { path: { message_id: 'om_bundle', file_key: 'file_nested' }, params: { type: 'file' } },
    ]);
    expect(cacheImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ staging: true }));
    expect(stage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fileName: 'report.pdf' }));
  });

  it('引用解析途中群许可失效，停止读取嵌套消息', async () => {
    const { resolve } = fixture();
    let allowed = true;
    const reply = resolve(() => allowed);
    allowed = false;
    expect(await reply).toBeNull();
    expect(larkMocks.message).toHaveBeenCalledTimes(1);
    expect(larkMocks.resource).not.toHaveBeenCalled();
  });

  it.each(['换号', '撤销群许可', '授权复核抛错'])('图片已暂存，文件暂存时%s，整批回收', async change => {
    const { im, resolve, discardImage, discardFile, stage, switchLogin } = fixture();
    let allowed = true;
    larkMocks.resource
      .mockResolvedValueOnce(resource('image/png'))
      .mockResolvedValueOnce(resource('application/pdf'));
    stage.mockImplementationOnce(async () => {
      if (change === '换号') switchLogin();
      else allowed = false;
      return { absPath: '/stage/report.pdf', discard: discardFile };
    });
    const reply = await resolve();
    const current = () => {
      if (!allowed && change === '授权复核抛错') throw new Error('FEISHU_GROUP_ACCESS_REVOKED');
      return allowed;
    };
    await expect(im.downloadMessageAttachments('om_bundle', reply!.attachments!, current))
      .rejects.toThrow('HISTORY_CONNECTION_CHANGED');
    expect(discardImage).toHaveBeenCalledTimes(1);
    expect(discardFile).toHaveBeenCalledTimes(1);
  });

  it('历史取图途中更换宿主账号时不再读取下层消息或下载', async () => {
    const { im, switchLogin } = fixture();
    larkMocks.request.mockImplementationOnce(async () => {
      switchLogin();
      return { code: 0, data: { items: [bundle, nested] } };
    });
    await expect(im.readHistoryImages('om_bundle', 'oc_chat', 'omt_topic')).rejects.toThrow('HISTORY_CONNECTION_CHANGED');
    expect(larkMocks.request).toHaveBeenCalledTimes(1);
    expect(larkMocks.resource).not.toHaveBeenCalled();
  });
});
