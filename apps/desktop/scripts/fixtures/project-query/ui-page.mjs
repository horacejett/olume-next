import assert from 'node:assert/strict';

export default {
  name: 'project-query',
  entry: './project-query-fixture.tsx',
  viewport: { width: 760, height: 640 },
  real: 'WorktreeChipsRow, branch popover, commit history, details, translations and themes',
  notCovered:
    'Mocked preload responses. No native confirmation, Git operations, Electron or device links.',
  stubs: {
    'src/renderer/hooks/useProjectPickerOptions':
      'export const getProjectPickerDisplayName = () => "Neptune";',
    'src/renderer/components/new-chat/FolderPickerPopover':
      'export const FolderPickerPopover = () => null; export const addRecentFolder = () => {};',
  },
  cases: {
    default: { about: 'Neptune branch, pagination and commit details' },
    'neptune-narrow': {
      about: 'Long changed file name in a narrow dialog',
      viewport: { width: 360, height: 580 },
    },
    'neptune-retry': { about: 'History retry after a failed query', data: { unavailable: true } },
  },
  async ready(page) {
    await page.getByTestId('create-agent-branch-chip').click();
    await page.getByRole('option', { name: 'main', exact: true }).waitFor();
  },
  async check(page, ui) {
    const title = await ui.t('newChat.projectHistory.open');
    const trigger = page.getByRole('button', { name: title, exact: false });
    await page.keyboard.press('Tab');
    assert.ok(await trigger.evaluate((button) => button.matches(':focus')));
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    if (ui.data.unavailable) {
      await page.getByRole('alert').waitFor();
      await ui.capture('retry');
    } else {
      const more = page.getByRole('button', { name: await ui.t('newChat.projectHistory.more') });
      await more.click();
      await page.getByText('Set up Neptune').waitFor();
      await ui.capture('history');
      await page.getByText('Neptune · Add observation plans').click();
      await page.getByText('src/Neptune/index.ts').waitFor();
      assert.ok(await page.getByText('main', { exact: true }).isVisible());
      assert.ok(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth));
      await ui.capture('details');
      await page.getByRole('button', { name: await ui.t('newChat.projectHistory.back') }).click();
      await page.getByText('Set up Neptune').waitFor();
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.locator('[data-testid="create-agent-branch-chip"]:focus').waitFor();
    await page.keyboard.press('Escape');
  },
};
