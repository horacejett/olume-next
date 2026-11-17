import assert from 'node:assert/strict';
export default {
  name: 'legacy-olume-import',
  entry: './fixture.tsx',
  viewport: { width: 900, height: 900 },
  real: 'LegacyOlumeImportSection, real settings/button styles and five-language resources; selection, export, import, open, undo and source-change states',
  notCovered:
    'Native directory/save dialogs, Electron renderer trust, owner switching and SQLite are covered separately by synthetic main tests; real old-user data and live services are not used',
  cases: {
    'legacy-schedule-rebuild': { about: 'Real task editor, explicit new model/session policy, paused receipt and undo' },
    'legacy-schedule-rebuild-narrow': { about: 'Real task editor in a narrow drawer', viewport: { width: 390, height: 1000 } },
    'legacy-agent-flow': {
      about: 'Agent archive selection and production history projection and actual message cards',
    },
    'legacy-agent-narrow': {
      about: 'Agent archive in a narrow view',
      viewport: { width: 390, height: 1000 },
    },
    'legacy-schedule-flow': {
      about: 'Explicit timezone, named original rules and paused draft receipt',
    },
    'legacy-schedule-narrow': {
      about: 'Schedule drafts in a narrow drawer',
      viewport: { width: 390, height: 1000 },
    },
    'legacy-provider-flow': {
      about: 'Inactive provider drafts and the existing connection editor',
    },
    'legacy-provider-narrow': {
      about: 'Provider drafts in a narrow settings view',
      viewport: { width: 390, height: 1000 },
    },
    'settings-entry': {
      about: 'Reach the legacy importer from the existing import settings selector',
    },
    default: { about: 'Manual read-only folder selection and import receipt' },
    'default-source': { about: 'Direct default-folder preflight in a narrow view', viewport: { width: 360, height: 960 } },
    'missing-default-source': { about: 'Missing default folder followed by manual selection' },
    'legacy-import-flow': { about: 'Changed-file acceptance for the new import UI' },
    narrow: { about: 'Narrow settings drawer', viewport: { width: 360, height: 960 } },
    'source-changed': { about: 'Source change requires rescan' },
    cancel: { about: 'Cancelling a pending scan' },
  },
  async check(page, ui) {
    const t = (key) => ui.t(`legacyOlumeImport:${key}`);
    if (ui.case === 'settings-entry')
      await page.getByRole('button', { name: await t('title'), exact: true }).click();
    if (['default-source', 'missing-default-source'].includes(ui.case)) {
      await page.getByRole('button', { name: await t('readDefault'), exact: true }).click();
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.sourceAction), 'choose-default');
      if (ui.case === 'default-source') {
        await page.getByRole('heading', { name: await t('results'), exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: await t('choose'), exact: true }).isEnabled(), true);
        await ui.capture('default-source');
        return;
      }
      await page.getByRole('alert').getByText(await t('issues.defaultMissing'), { exact: true }).waitFor();
      await ui.capture('missing-default-source');
    }
    await page.getByRole('button', { name: await t('choose'), exact: true }).click();
    if (ui.case === 'missing-default-source') {
      await page.getByRole('heading', { name: await t('results'), exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.sourceAction), 'choose');
      assert.equal(await page.getByRole('alert').count(), 0);
      await ui.capture('manual-source');
      return;
    }
    if (ui.case.startsWith('legacy-agent')) {
      const sourceRequests = [];
      page.on('request', (request) => {
        if (/example\.invalid|cindy-media:\/\/untrusted|never-read/.test(request.url()))
          sourceRequests.push(request.url());
      });
      await page.getByText('Agent archive', { exact: true }).waitFor();
      assert.equal(await page.getByRole('radio').nth(1).isEnabled(), false);
      await ui.capture('agent-candidates');
      await page.getByRole('button', { name: await t('agents.import'), exact: true }).click();
      await page.getByRole('button', { name: await t('open'), exact: true }).click();
      const archive = page.locator('[data-agent-archive-view]');
      await archive.getByText(/Historical cancellation/).waitFor();
      await archive.scrollIntoViewIfNeeded();
      await archive.getByRole('button', { name: await ui.t('chat.workGroup.workDetails'), exact: true }).click();
      await archive.getByRole('button', { name: /legacy:Read/ }).click();
      await archive.getByText(/Historical failure/).waitFor();
      await ui.capture('agent-history');
      await archive.getByText(/Historical failure/).scrollIntoViewIfNeeded();
      await ui.capture('agent-tool-result');
      await archive.getByText(/Historical cancellation/).scrollIntoViewIfNeeded();
      await ui.capture('agent-cancellation');
      assert.deepEqual(sourceRequests, []);
      assert.equal(
        await archive
          .locator('a[href*="untrusted"],a[href*="session/old"],img[src*="untrusted"]')
          .count(),
        0,
      );
      assert.equal(
        await archive
          .locator(
            'img[src*="example.invalid"],iframe,video,a[href*="example.invalid"],a[href*="never-read"]',
          )
          .count(),
        0,
      );
      await page.getByRole('button', { name: await t('undo'), exact: true }).click();
      await ui.capture('agent-undone');
      return;
    }
    if (ui.case.startsWith('legacy-schedule')) {
      const save = page.getByRole('button', { name: await t('schedules.import'), exact: true });
      await save.waitFor();
      assert.equal(await save.isEnabled(), false);
      const timezone = page.getByRole('combobox', {
        name: await t('schedules.timezone'),
        exact: true,
      });
      await timezone.fill('America/New_York');
      await page.getByText(await t('schedules.reasons.dst'), { exact: true }).waitFor();
      await ui.capture('schedule-dst-review');
      await timezone.fill('UTC');
      await ui.capture('schedule-candidates');
      await save.click();
      if (ui.case.startsWith('legacy-schedule-rebuild')) {
        await page.getByRole('button', { name: await t('schedules.rebuild.open'), exact: true }).click();
        const dialog = page.getByRole('dialog');
        const submit = dialog.getByRole('button', { name: await t('schedules.rebuild.create'), exact: true });
        await submit.waitFor();
        assert.equal(await submit.isEnabled(), false);
        await ui.capture('rebuild-empty');
        await dialog.getByRole('button', { name: await t('schedules.rebuild.model'), exact: true }).click();
        await page.getByText('Synthetic Model', { exact: true }).click();
        await dialog.getByRole('radio', { name: await ui.t('scheduler.editor.runSession.fresh'), exact: true }).click();
        await dialog.getByRole('checkbox', { name: await t('schedules.rebuild.reviewed'), exact: true }).check();
        assert.equal(await submit.isEnabled(), true);
        await dialog.getByRole('checkbox', { name: await t('schedules.rebuild.desktop'), exact: true }).check();
        assert.equal(await submit.isEnabled(), false);
        await dialog.getByRole('checkbox', { name: await t('schedules.rebuild.desktop'), exact: true }).uncheck();
        await dialog.getByRole('checkbox', { name: await t('schedules.rebuild.reviewed'), exact: true }).check();
        await ui.capture('rebuild-configured');
        await submit.click();
        assert.equal(await submit.isEnabled(), false);
        assert.equal(await dialog.getByRole('checkbox', { name: await t('schedules.rebuild.desktop'), exact: true }).isEnabled(), false);
        await submit.dispatchEvent('click');
        assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.rebuildCalls), 1);
        await page.evaluate(() => window.__uiPage.emit('fixture.finishRebuild', null));
        const link = page.getByRole('link', { name: await t('schedules.rebuild.view'), exact: true });
        await link.waitFor();
        assert.equal(await link.getAttribute('href'), '/cc-agent/scheduled?focus=new-paused');
        const submitted = await page.evaluate(() => window.__uiPage.ctx.data.rebuildInput);
        assert.equal(submitted.model, 'synthetic-model');
        assert.equal(submitted.persistentSession, false);
        assert.deepEqual(submitted.notify, { desktop: false, feishu: false, wecomGroup: false });
        assert.equal(submitted.targetSessionId, undefined);
        assert.equal(submitted.workingDir, undefined);
        await ui.capture('rebuild-created');
        await page.getByRole('button', { name: await t('schedules.rebuild.undo'), exact: true }).click();
        await page.getByText(await t('schedules.rebuild.states.undone'), { exact: true }).waitFor();
        await ui.capture('rebuild-undone');
        return;
      }
      await page.getByRole('button', { name: await t('schedules.open'), exact: true }).click();
      await page.getByText(await t('schedules.prompt'), { exact: true }).click();
      await ui.capture('schedule-draft');
      await page.getByRole('button', { name: await t('providers.undo'), exact: true }).click();
      await ui.capture('schedule-undone');
      return;
    }
    if (ui.case.startsWith('legacy-provider')) {
      await page.getByText('本地研发 · Local models', { exact: true }).waitFor();
      assert.equal(await page.getByRole('radio').nth(1).isEnabled(), false);
      await ui.capture('provider-candidates');
      await page.getByRole('button', { name: await t('providers.import'), exact: true }).click();
      await page
        .getByRole('button', { name: await t('providers.configure'), exact: true })
        .waitFor();
      await ui.capture('provider-draft');
      await page.getByRole('button', { name: await t('providers.configure'), exact: true }).click();
      await page.locator('input[value="本地研发 · Local models"]').waitFor();
      await ui.capture('provider-editor');
      await page
        .getByRole('button', { name: await ui.t('settings.providers.custom.cancel'), exact: true })
        .click();
      await page.getByRole('button', { name: await t('providers.undo'), exact: true }).click();
      await ui.capture('provider-undone');
      return;
    }
    if (ui.case === 'cancel') {
      await page.getByRole('button', { name: await t('cancel'), exact: true }).click();
      await page.getByRole('alert').waitFor();
      assert.equal(
        await page.getByRole('button', { name: await t('rescan'), exact: true }).isEnabled(),
        true,
      );
      await ui.capture('cancelled');
      return;
    }
    await page.getByRole('radio').first().waitFor();
    await page.getByText('项目讨论 · 合成历史', { exact: true }).waitFor();
    assert.equal(await page.getByRole('radio').nth(1).isEnabled(), false);
    await ui.capture('scanned');
    await page.getByRole('button', { name: await t('export'), exact: true }).click();
    await page.waitForFunction(() => window.__uiPage.ctx.data.exported === true);
    await page.getByRole('button', { name: await t('import'), exact: true }).click();
    if (ui.case === 'source-changed') {
      await page.getByRole('alert').waitFor();
      assert.equal(await page.getByRole('radio').count(), 0);
      await ui.capture('source-changed');
      return;
    }
    const open = page.getByRole('button', { name: await t('open'), exact: true });
    await open.waitFor();
    await ui.capture('imported');
    if (ui.case !== 'settings-entry') {
      await open.click();
      assert.equal(
        await page.evaluate(() => window.__uiPage.ctx.data.opened),
        'legacy-olume-' + 'a'.repeat(32),
      );
    }
    await page.getByRole('button', { name: await t('undo'), exact: true }).click();
    await open.waitFor({ state: 'hidden' });
    await ui.capture('undone');
  },
};
