import assert from 'node:assert/strict';
export default {
  name: 'legacy-olume-import',
  entry: './fixture.tsx',
  viewport: { width: 900, height: 900 },
  real: 'LegacyOlumeImportSection, real settings/button styles and five-language resources; selection, export, import, open, undo and source-change states',
  notCovered:
    'Native directory/save dialogs, Electron renderer trust, owner switching and SQLite are covered separately by synthetic main tests; real old-user data and live services are not used',
  cases: {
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
    default: { about: 'Read-only copy selection and import receipt' },
    'legacy-import-flow': { about: 'Changed-file acceptance for the new import UI' },
    narrow: { about: 'Narrow settings drawer', viewport: { width: 360, height: 960 } },
    'source-changed': { about: 'Source change requires rescan' },
    cancel: { about: 'Cancelling a pending scan' },
  },
  async check(page, ui) {
    const t = (key) => ui.t(`legacyOlumeImport:${key}`);
    if (ui.case === 'settings-entry')
      await page.getByRole('button', { name: await t('title'), exact: true }).click();
    await page.getByRole('button', { name: await t('choose'), exact: true }).click();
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
