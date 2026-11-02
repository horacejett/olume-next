import assert from 'node:assert/strict';

export default {
  name: 'group-capabilities',
  entry: './group-capabilities-fixture.tsx',
  viewport: { width: 900, height: 900 },
  real: 'ChatGroupSettings entry, BotSettingsDrawer, React Router navigation and draft close guard, translations and themes',
  notCovered:
    'Full group chat, capability editor contents, real authorization, autosave persistence and Electron; capability contents and stores are fixture replacements',
  stubs: {
    'src/renderer/features/bots/botStore':
      'export const useBotProfiles = () => window.__uiPage.ctx.data.profiles;',
    'src/renderer/features/bots/botGroupStore': 'export const refreshBotGroups = () => {};',
    'src/renderer/features/bots/useRemoteBots': 'export const useRemoteBots = () => [];',
    'src/renderer/features/bots/companionCloudStore':
      'export const useCompanionCloud = () => ({ demotedBotIds: [] });',
    'src/renderer/features/bots/RemoteBotSettings': 'export const RemoteBotSettings = () => null;',
    'src/renderer/features/bots/BotsHomeView': `
      import { createElement, useEffect } from 'react';
      import { useTranslation } from 'react-i18next';
      export function BotSettings({ bot, initialPage, beforeCloseRef }) {
        const { t } = useTranslation();
        useEffect(() => {
          beforeCloseRef.current = async () => {
            window.__uiPage.ctx.data.guardCalls += 1;
            return !window.__uiPage.ctx.data.blockClose;
          };
          return () => { beforeCloseRef.current = null; };
        }, [beforeCloseRef]);
        return createElement('div', { 'data-testid': 'capability-page', 'data-bot-id': bot.id,
          'data-initial-page': initialPage, className: 'p-5 text-14' }, t('bots.capabilities.title'));
      }`,
  },
  cases: {
    default: { about: 'Open the second owned companion, then close to the same mounted group' },
    paused: { about: 'Paused companion closes to the group instead of the companion list' },
    archived: { about: 'Archived companion closes to the group instead of the home page' },
    'draft-protected': {
      about: 'Rejected close guard keeps the group and drawer until the draft can be left',
    },
    private: {
      about: 'Private companion route ignores a settingsBot parameter for another companion',
    },
  },
  async check(page, ui) {
    const key = 'bots.groupChat.server.settings.';
    const fromGroup = ui.case !== 'private';
    if (fromGroup) {
      await page
        .getByRole('button', { name: await ui.t(key + 'configureCapabilities'), exact: true })
        .nth(1)
        .click();
    }
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    const content = page.getByTestId('capability-page');
    assert.equal(await content.getAttribute('data-bot-id'), fromGroup ? 'second' : 'first');
    assert.equal(await content.getAttribute('data-initial-page'), 'capabilities');
    const opened = new URL(
      await page.evaluate(() => window.__uiPage.ctx.data.location),
      'https://olume.invalid',
    );
    assert.equal(opened.pathname, fromGroup ? '/bots/groups/room' : '/bots/first');
    if (fromGroup) {
      assert.equal(opened.searchParams.get('groupSettings'), null);
      assert.equal(opened.searchParams.get('settingsBot'), 'second');
      await dialog
        .getByText(await ui.t(key + 'capabilityScope', { name: 'Second' }), { exact: true })
        .waitFor();
    }
    await ui.capture('capability-drawer');
    const close = dialog.getByRole('button', { name: await ui.t('bots.close'), exact: true });
    await close.click();
    if (ui.case === 'draft-protected') {
      await page.waitForFunction(() => window.__uiPage.ctx.data.guardCalls === 1);
      assert.equal(await dialog.isVisible(), true);
      await ui.capture('draft-keeps-drawer');
      await page.evaluate(() => {
        window.__uiPage.ctx.data.blockClose = false;
      });
      await close.click();
    }
    await dialog.waitFor({ state: 'hidden' });
    const closed = new URL(
      await page.evaluate(() => window.__uiPage.ctx.data.location),
      'https://olume.invalid',
    );
    assert.equal(closed.pathname, fromGroup ? '/bots/groups/room' : '/bots/first');
    for (const key of ['settings', 'settingsBot', 'settingsPage'])
      assert.equal(closed.searchParams.get(key), null);
    assert.equal(
      await page.evaluate(() => window.__uiPage.ctx.data.groupMounts),
      fromGroup ? 1 : 0,
    );
    if (fromGroup) await page.getByTestId('group-entry').waitFor();
    await ui.capture('closed-original-route');
  },
};
