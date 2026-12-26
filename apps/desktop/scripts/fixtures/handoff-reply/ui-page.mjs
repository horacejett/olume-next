import assert from 'node:assert/strict';

export default {
  name: 'handoff-reply', entry: './fixture.tsx', viewport: { width: 680, height: 280 },
  real: '跨机交接工具回执解析、AssistantMessage、回信提示和授权按钮',
  notCovered: '设备和授权开关使用内存样例，不写入系统设置，不连接其他电脑',
  stubs: {
    'src/renderer/components/chat/GhostToolCard': 'export const CARD_EXPAND_TOGGLE_EVENT = "xdt-card-expand-toggle"; export const GhostToolCard = () => null; export const MailCardEditor = () => null;',
  },
  cases: {
    default: { about: '消息已发出，用户可开启本机远控' },
    legacy: { about: '旧端未发送，授权后仍需显式重试', viewport: { width: 320, height: 340 } },
    revoked: { about: '已撤销的设备可单独恢复', viewport: { width: 320, height: 340 } },
    'revoked-legacy': { about: '已撤销的旧设备未发送，恢复后可重试' },
  },
  async check(page, ui) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const notice = page.getByTestId('reply-access-notice');
    const key = 'chat.botStartedTasks.replyAccess.';
    const revoked = ui.case.startsWith('revoked');
    const sent = !ui.case.endsWith('legacy');
    const button = notice.getByRole('button', { name: await ui.t(key + (revoked ? 'restore' : 'allow')) });
    await button.waitFor();
    const message = await ui.t(key + (revoked ? 'revoked' : 'off') + (sent ? 'Sent' : 'NotSent'));
    assert.ok((await notice.innerText()).includes(message));
    assert.equal(await notice.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), true);
    await button.focus();
    await ui.capture('keyboard');
    await button.press('Enter');
    await notice.getByText(await ui.t(key + (sent ? 'grantedSent' : 'grantedNotSent'))).waitFor();
    assert.equal(await notice.getByRole('button').count(), 0);
    await ui.capture('allowed');
  },
};
