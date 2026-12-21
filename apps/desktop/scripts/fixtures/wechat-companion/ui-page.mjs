export default {
  name: 'wechat-companion',
  entry: './wechat-companion-fixture.tsx',
  viewport: { width: 620, height: 900 },
  real: 'BotChannelsPage, WechatBotSection, useWechatBot, existing connection accordion and translations',
  notCovered: 'Real account login, Tencent scan authorization, persisted binding and message delivery',
  cases: {
    default: { about: 'New WeChat connection for a teammate', data: {} },
    existing: { about: 'Reuse the already authorized personal WeChat connection', data: { bound: true } },
    assigned: { about: 'Connected teammate and remove-link action', data: { bound: true, companionBotId: 'fixture-olume' } },
    other: { about: 'Another teammate owns this connection', data: { bound: true, companionBotId: 'fixture-other' } },
  },
  async check(page, ui) {
    const trigger = page.locator('#companion-im-wechat-trigger');
    await trigger.getByRole('status').waitFor();
    await trigger.click();
    const panel = page.locator('#companion-im-wechat-panel');
    await panel.waitFor();
    const expected = {
      default: 'actions.connect',
      existing: 'companion.useExisting',
      assigned: 'companion.remove',
      other: 'companion.other',
    }[ui.case];
    const label = await ui.t(`settings.wechatBot.${expected}`, { name: 'OLUME' });
    await panel.getByText(label, { exact: true }).waitFor();
    await panel.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)));
  },
};
