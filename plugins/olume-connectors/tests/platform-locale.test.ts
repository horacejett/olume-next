import { expect, it } from 'vitest';
import { accountLabel, actionDisplay, actionSearchQuery, chineseText, credentialLabel, parameterDisplay } from '../platform-locale.js';

it('保留目录提供的中文操作名称和说明', () => {
  expect(actionDisplay({ id: 'provider.custom', name: '清理记录', operationType: 'destructive',
    description: '清理当前工作区的旧记录。' })).toEqual({
    title: '清理记录', description: '清理当前工作区的旧记录。', effect: '可能造成不可逆更改', original: '',
  });
});

it('中文操作、原始标识和平台说明分开展示，未知动作不猜测接口语义', () => {
  expect(actionDisplay({ id: 'hackernews.get_user', operationType: 'read', description: 'Get the user profile.' }))
    .toEqual({ title: '查询用户', description: '按用户名查询公开资料。', effect: '读取数据', original: 'Get the user profile.' });
  expect(actionDisplay({ id: 'googledrive.changes.getStartPageToken' }).title).toBe('获取变更起始页令牌');
  expect(actionDisplay({ id: 'github.list_my_repositories' }).title).toBe('列出我的仓库');
  expect(actionDisplay({ id: 'github.add_issue_assignees', operationType: 'write' }).title).toBe('添加议题负责人');
  expect(actionDisplay({ id: 'feishu.batch_get_messages', operationType: 'read' }).title).toBe('批量获取消息');
  expect(actionDisplay({ id: 'dingtalk_bot.send_markdown_message', operationType: 'write' }).title).toBe('发送 Markdown 消息');
  expect(actionDisplay({ id: 'googledrive.approvals.list', operationType: 'read' }).title).toBe('列出审批');
  expect(actionDisplay({ id: 'provider.vendorOperation', operationType: 'write', description: 'Run vendor operation.' }))
    .toEqual({ title: '平台操作', description: '修改平台数据', effect: '修改平台数据', original: 'Run vendor operation.' });
  expect(chineseText('Connect your account')).toBe('');
  expect(chineseText('查看 Google Drive 文件')).toBe('查看 Google Drive 文件');
});

it('查询可使用中文常用词和精确接口名，其余原样交给原目录', () => {
  expect(actionSearchQuery('Hacker News 查询用户')).toBe('Hacker News get user');
  expect(actionSearchQuery('googledrive.changes.getStartPageToken')).toBe('googledrive.changes.getStartPageToken');
  expect(actionSearchQuery('自定义查询')).toBe('自定义查询');
  const longQuery = '查询用户 '.repeat(49);
  expect(actionSearchQuery(longQuery)).toBe(longQuery);
});

it('凭据与参数显示中文标签并保留真实 API 键名与枚举值', () => {
  expect(credentialLabel({ label: 'Email Validation API Key', key: 'apiKey' })).toBe('邮箱验证 API 密钥');
  expect(credentialLabel({ label: '访问授权密钥', key: 'clientSecret' })).toBe('访问授权密钥');
  expect(credentialLabel({ label: 'Custom Box Key', key: 'vendorBox' })).toBe('平台凭据 · vendorBox');
  expect(parameterDisplay({ name: 'pageSize', type: 'integer', description: '每页返回的条数' }))
    .toEqual({ name: '每页数量（pageSize）', type: '整数', description: '每页返回的条数' });
  expect(parameterDisplay({ name: 'vendorValue', type: '"read" | "write"', description: 'Choose a mode.' }))
    .toEqual({ name: 'vendorValue', type: '"read" | "write"', description: '' });
});

it('本地化上游默认账号名称，用户自定义连接名称保持原样', () => {
  expect(accountLabel('default')).toBe('默认账号');
  expect(accountLabel('My-Team')).toBe('My-Team');
});
