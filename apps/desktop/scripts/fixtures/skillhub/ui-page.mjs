import assert from 'node:assert/strict';
export default {
  name: 'skillhub-publish-recovery',
  entry: './publish-recovery-fixture.tsx',
  viewport: { width: 900, height: 820 },
  real: 'PublishDialog, publishErrorMap, translations, form, confirmation and explicit recovery interaction',
  notCovered:
    'Synthetic owner and IPC; no Electron or production service. Full publisher/network/process recovery has a separate HTTP fixture.',
  stubs: {
    'src/renderer/contexts/AuthContext': `export const useAuth = () => ({ dataOwnerId: 'recovery-owner', dataOwnerGeneration: 1, user: { membershipKind: 'personal', orgSlug: null }, mode: 'cloud' });`,
    'src/renderer/features/skillhub/hooks/useSkillhub': 'export const refresh = async () => [];',
    'src/renderer/features/skillhub/hooks/useSkillSync':
      'export const triggerIncrementalSync = async () => {};',
    'src/renderer/features/skillhub/hooks/useSkillFolderHash':
      'export const invalidateHash = () => {};',
  },
  cases: {
    default: { about: 'Unknown commit outcome requires explicit recovery of the original version' },
    missing: { about: 'Another account or service has no matching pending operation' },
    storage: { about: 'Unavailable recovery storage stops submission without losing records' },
  },
  async check(page, ui) {
    assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.calls ?? 0), 0);
    await page
      .getByPlaceholder(await ui.t('skillhub.publishDialog.changelogPlaceholder'))
      .fill('Local edits remain on this computer.');
    await page
      .getByRole('button', { name: await ui.t('skillhub.publishDialog.startPublish'), exact: true })
      .click();
    await page
      .getByRole('button', {
        name: await ui.t('skillhub.publishDialog.confirmPublish'),
        exact: true,
      })
      .click();
    const code =
      ui.case === 'missing'
        ? 'PUBLISH_RECOVERY_NOT_FOUND'
        : ui.case === 'storage'
          ? 'PUBLISH_RECOVERY_STORAGE_FAILED'
          : 'PUBLISH_RECOVERY_REQUIRED';
    await page
      .getByText(await ui.t(`skillhub.publishError.${code}.title`), { exact: true })
      .waitFor();
    assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.calls), 1);
    await ui.capture('recovery-result');
    const recover = page.getByRole('button', {
      name: await ui.t('skillhub.publishError.actions.recoverPublication'),
      exact: true,
    });
    if (ui.case !== 'default') {
      assert.equal(await recover.count(), 0);
      return;
    }
    await recover.click();
    await page
      .getByText(await ui.t('skillhub.publishDialog.recoveredPublication', { version: '1.0.1' }), {
        exact: true,
      })
      .waitFor();
    assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.calls), 2);
    await page.evaluate(() =>
      window.__uiPage.emit('skillhub:publish-progress', {
        phase: 'scan-result',
        name: 'meeting-notes',
        status: 'pending',
        gates: [],
      }),
    );
    await page
      .getByPlaceholder(await ui.t('skillhub.publishDialog.changelogPlaceholder'))
      .waitFor({ state: 'hidden' });
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await ui.capture('original-version-confirmed');
  },
};
