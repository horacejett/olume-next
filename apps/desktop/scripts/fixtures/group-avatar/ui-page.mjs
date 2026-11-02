import assert from 'node:assert/strict';

export default {
  name: 'group-avatar',
  entry: './group-avatar-fixture.tsx',
  viewport: { width: 560, height: 900 },
  real: 'ChatGroupSettings and ProfileEditDialog, real controls, translations and Light/Dark themes',
  notCovered:
    'Real login, image uploads, server persistence and mobile rendering; network and stores use fixture data',
  stubs: {
    'src/renderer/features/bots/botStore': 'export const useBotProfiles = () => [];',
    'src/renderer/features/bots/botGroupStore':
      'export const refreshBotGroups = () => { const ctx = window.__uiPage?.ctx; if (ctx) ctx.data.refreshes = (ctx.data.refreshes ?? 0) + 1; };',
    'src/renderer/features/bots/ChatServerControls':
      'export const chatErrorKey = () => "bots.groupChat.server.requestFailed";',
  },
  cases: {
    'settings-snapshot': {
      about: 'Saved group fields wait for a new snapshot; repeated save retries only the read',
    },
    default: { about: 'Group-only avatar editor, without account profile controls' },
    narrow: {
      about: 'Group avatar editor fits a narrow window',
      viewport: { width: 320, height: 900 },
    },
    'older-server': { about: 'Older servers expose no group avatar or account editor fallback' },
    save: { about: 'Choose, crop and save only this group avatar' },
    'cancel-crop': { about: 'Cancel crop then form without any saved avatar' },
    'save-failure': { about: 'Failed save keeps the cropped draft available for retry' },
    reset: { about: 'Reset only the group override' },
    'human-owner': { about: 'Only human group members have an ownership transfer action' },
  },
  async check(page, ui) {
    const key = 'bots.groupChat.server.settings.';
    if (ui.case === 'settings-snapshot') {
      const name = page.getByRole('textbox', { name: await ui.t(key + 'name'), exact: true });
      const topic = page.getByRole('textbox', { name: await ui.t(key + 'topic'), exact: true });
      const form = page.locator('form').filter({ has: name });
      const save = form.getByRole('button', { name: await ui.t(key + 'save'), exact: true });
      await name.fill('Saved group');
      await topic.fill('Saved topic');
      await save.click();
      await page.waitForFunction(() => window.__uiPage.ctx.data.refreshes === 1);
      assert.equal(await name.inputValue(), 'Saved group');
      assert.equal(await topic.inputValue(), 'Saved topic');
      assert.equal(await name.isDisabled(), true);
      await ui.capture('saved-awaiting-snapshot');
      await save.click();
      await page.waitForFunction(() => window.__uiPage.ctx.data.refreshes === 2);
      const calls = await page.evaluate(() => window.__uiPage.ctx.data.updateCalls);
      assert.deepEqual(calls, [
        {
          type: 'update',
          name: 'Saved group',
          topic: 'Saved topic',
          description: '',
          responseMode: 'all',
          speakingMode: 'auto',
          expectedRevision: 1,
        },
      ]);
      await page.evaluate(() => {
        window.__uiPage.ctx.data.applySnapshot({
          revision: 2,
          name: 'Saved group',
          topic: 'Saved topic',
        });
      });
      await page.waitForFunction(() => !document.querySelector('form input').disabled);
      assert.equal(await name.inputValue(), 'Saved group');
      await ui.capture('new-snapshot-ready');
      await topic.fill('Next draft');
      await save.click();
      await page.waitForFunction(() => window.__uiPage.ctx.data.updateCalls.length === 2);
      assert.deepEqual(await page.evaluate(() => window.__uiPage.ctx.data.updateCalls[1]), {
        type: 'update',
        name: 'Saved group',
        topic: 'Next draft',
        description: '',
        responseMode: 'all',
        speakingMode: 'auto',
        expectedRevision: 2,
      });
      return;
    }
    if (ui.case === 'human-owner') {
      await page.getByRole('button', { name: /Companion/ }).click();
      assert.equal(
        await page.getByRole('button', { name: await ui.t(key + 'transfer'), exact: true }).count(),
        0,
      );
      await ui.capture('companion-no-transfer');
      await page.getByRole('button', { name: /Alex/ }).click();
      await page.getByRole('button', { name: await ui.t(key + 'transfer'), exact: true }).waitFor();
      await ui.capture('human-transfer');
      await page.getByRole('button', { name: await ui.t(key + 'transfer'), exact: true }).click();
      await page.getByText(await ui.t(key + 'transferHint'), { exact: true }).waitFor();
      await ui.capture('human-transfer-confirmation');
      return;
    }
    const edit = page.getByRole('button', { name: await ui.t(key + 'groupAvatar'), exact: true });
    if (ui.case === 'older-server') {
      assert.equal(await edit.count(), 0);
      assert.equal(
        await page
          .getByRole('button', { name: await ui.t(key + 'editProfile'), exact: true })
          .count(),
        0,
      );
      return;
    }
    await edit.click();
    await page.getByText(await ui.t(key + 'groupAvatarHint'), { exact: true }).waitFor();
    assert.equal(await page.getByRole('alertdialog').getByRole('textbox').count(), 0);
    await ui.capture('group-avatar-dialog');
    const button = async (name) =>
      page.getByRole('button', {
        name: await ui.t('settings.userProfile.edit.' + name),
        exact: true,
      });
    if (ui.case === 'reset') {
      await (await button('resetAvatar')).click();
      await (await button('save')).click();
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
      assert.deepEqual(await page.evaluate(() => window.__uiPage.ctx.data.avatarCalls), [
        { groupId: 'group-avatar-fixture', actorId: 'me', type: 'reset' },
      ]);
    }
    if (['save', 'cancel-crop', 'save-failure'].includes(ui.case)) {
      await (await button('changeAvatar')).click();
      await page
        .getByRole('group', { name: await ui.t('settings.userProfile.edit.crop.stageLabel') })
        .waitFor();
      await ui.capture('crop');
      if (ui.case === 'cancel-crop') {
        await (await button('cancel')).click();
        await (await button('save')).waitFor();
        await (await button('cancel')).click();
        await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
        assert.deepEqual(await page.evaluate(() => window.__uiPage.ctx.data.avatarCalls), []);
        return;
      }
      await (await button('crop.done')).click();
      await (await button('save')).waitFor();
      await ui.capture('cropped-preview');
      await (await button('save')).click();
      if (ui.case === 'save-failure') {
        await page
          .getByText(await ui.t('settings.userProfile.edit.saveFailed'), { exact: true })
          .waitFor();
        await ui.capture('failed-draft');
        await page.evaluate(() => {
          window.__uiPage.ctx.data.retry = true;
        });
        await (await button('save')).click();
      }
      await page.getByRole('alertdialog').waitFor({ state: 'hidden' });
      const calls = await page.evaluate(() => window.__uiPage.ctx.data.avatarCalls);
      assert.equal(calls.length, ui.case === 'save' ? 1 : 2);
      for (const call of calls) {
        assert.equal(call.groupId, 'group-avatar-fixture');
        assert.equal(call.actorId, 'me');
        assert.equal(call.type, 'set');
        assert.ok(call.bytes > 0 && call.bytes < 5 * 1024 * 1024);
        assert.ok(['image/png', 'image/jpeg'].includes(call.mimeType));
      }
      if (calls.length === 2) assert.deepEqual(calls[0], calls[1]);
    }
  },
};
