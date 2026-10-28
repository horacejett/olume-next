/**
 * Contract tests for Plugin detail description normalization.
 * [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
 */

import { describe, expect, it } from 'vitest';

import { ghostPluginSummary } from '../../features/plugin/lib/ghostPluginDetailModel';

describe('ghostPluginDetailModel', () => {
  // 云目录的默认产品介绍需要适配，用户内容、命令 ID 和来源不得被批量替换。
  // 旧用例只有空白归一化；服务方说明 + 同文用户说明区分两个可观察结果，unit 层。
  it('适配服务方产品说明，保留协议指令和第三方原文', () => {
    const source = 'Cindy 图像能力，支持 $cindy-art';
    expect(ghostPluginSummary(source, 'cindy-art', 'Cindy')).toBe('OLUME 图像能力，支持 $cindy-art');
    expect(ghostPluginSummary(source, 'cindy-art', 'Other author')).toBe(source);
  });
  it('preserves the complete normalized description', () => {
    expect(ghostPluginSummary('Generate images. Includes editing and export.', 'xd-mivo')).toBe(
      'Generate images. Includes editing and export.',
    );
    expect(ghostPluginSummary('生成图片、视频和音乐。支持更多高级设置。', 'xd-mivo')).toBe(
      '生成图片、视频和音乐。支持更多高级设置。',
    );
    expect(
      ghostPluginSummary('访问  aigc.example.com\n生成图片。支持更多高级设置。', 'xd-mivo'),
    ).toBe('访问 aigc.example.com 生成图片。支持更多高级设置。');
    expect(ghostPluginSummary('   ', 'xd-mivo')).toBe('xd-mivo');
  });
});
