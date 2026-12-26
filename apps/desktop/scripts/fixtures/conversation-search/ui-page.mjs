// 适配 makecindy/cindy v0.1.206（ac1bb38c），Copyright XD Inc.，Apache-2.0。
import assert from 'node:assert/strict';

export default {
  name: 'conversation-search',
  entry: './fixture.tsx',
  viewport: { width: 360, height: 340 },
  real: 'SearchResultsBody, SearchResultRow, SearchResultTaskMenu, SessionTaskMenu, TaskMoveSubmenu and theme tokens',
  notCovered: 'Live database search, device-link transport, project writes, pinned filter, row tag dots and the mobile native screen',
  stubs: {
    'src/renderer/contexts/AuthContext': {
      partial: 'export const useAuth = () => ({ dataOwnerId: "fixture-owner", isAuthenticated: true }); export const useOptionalAuthDeviceId = () => null; export const useOptionalAuthUser = () => null; export const useOptionalDataOwnerGeneration = () => 0;',
    },
  },
  cases: {
    'emoji-titles': { about: 'Search for 🚀 without matching or marking unrelated emoji', viewport: { width: 360, height: 220 } },
    'project-filter': { about: 'Switch between all projects and a multi-project selection', viewport: { width: 640, height: 480 } },
    'path-highlights': { about: 'Repeated path matches preserve Unicode and all path text' },
    default: { about: 'Title and path highlights, long and short search titles' },
    'rail-menu': { about: 'Type a query in the collapsed sidebar, dismiss the project menu, then close search', viewport: { width: 820, height: 680 } },
    'project-menu': { about: 'Search task project move, keyboard and Escape focus', viewport: { width: 680, height: 660 } },
    narrow: { about: 'Titles stay readable in the narrow sidebar', viewport: { width: 260, height: 340 } },
    'context-menu': { about: 'Right-clicking a searched task opens SessionTaskMenu; companion chats stay excluded', viewport: { width: 420, height: 520 } },
  },
  async check(page, ui) {
    if (ui.case === 'emoji-titles') {
      const rows = page.locator('[data-session-id]');
      assert.equal(await rows.count(), 2);
      assert.deepEqual(await rows.locator('mark').allTextContents(), ['🚀', '🚀']);
      return;
    }
    if (ui.case === 'path-highlights') {
      for (const [id, path, expected] of [
        ['adjacent', '/😀/AaAa/İ/AbCd', ['AaAa', 'İ', 'AbC']],
        ['scattered', '/A-a-A-a-A-a-A-a-A/keep-end', ['A', 'a', 'A', 'a', 'A', 'a', 'A', 'a']],
      ]) {
        const row = page.locator(`[data-session-id="${id}"]`);
        const subtitle = row.getByText(path, { exact: true });
        assert.equal(await subtitle.textContent(), path);
        assert.deepEqual(await subtitle.locator('mark').allTextContents(), expected);
        // 无正文命中时，项目目录只在副标题展示一次，避免重复占据一行。
        assert.equal((await row.textContent()).split(path).length, 2);
        assert.equal(await row.locator('mark').count(), expected.length);
      }
      return;
    }
    if (ui.case === 'project-filter') {
      const input = page.getByRole('textbox');
      const openSearch = page.getByRole('button', { name: await ui.t('ccAgent.search.open'), exact: true });
      await input.press('Escape');
      await input.waitFor({ state: 'hidden', timeout: 3000 });
      await openSearch.click();
      await page.locator('button[aria-haspopup="menu"]').click();
      const projects = page.locator('[role="menuitem"][aria-haspopup="menu"]')
        .filter({ hasText: await ui.t('ccAgent.sidebar.filterProjectsHeading') });
      await projects.hover();
      const project = page.getByRole('menuitem', { name: /cindy-demo/ });
      const secondProject = page.getByRole('menuitem', { name: /design-system/ });
      const all = page.getByRole('menuitem', { name: await ui.t('ccAgent.search.filter.allProjects'), exact: true });
      await project.click();
      await secondProject.click();
      for (const option of [project, secondProject]) {
        assert.equal(await option.locator('svg.lucide-check').count(), 1);
      }
      assert.equal(await all.locator('svg.lucide-check').count(), 0);
      await all.click();
      assert.equal(await all.locator('svg.lucide-check').count(), 1);
      assert.equal(await project.locator('svg.lucide-check').count(), 0);
      assert.equal(await secondProject.locator('svg.lucide-check').count(), 0);
      await projects.press('Escape');
      await input.waitFor();
      return;
    }
    if (ui.case === 'rail-menu') {
      const input = page.getByRole('textbox');
      await input.fill('Searchable');
      const row = page.locator('[data-session-id="fixture-0"] button').first();
      await row.press('Shift+F10');
      const move = page.getByRole('menuitem', { name: await ui.t('ccAgent.sidebar.sessionMenu.moveToProject'), exact: true });
      await move.press('ArrowRight');
      await page.getByRole('menuitem', { name: 'Design /projects/design', exact: true }).waitFor();
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement === document.querySelector('[data-session-id="fixture-0"] button'));
      assert.equal(await input.inputValue(), 'Searchable');
      assert.equal(await page.locator('body').getAttribute('data-moved-session'), null);
      await page.getByRole('menu').first().waitFor({ state: 'detached' });
      const tip = page.getByRole('tooltip');
      if (await tip.isVisible()) {
        await page.keyboard.press('Escape');
        await tip.waitFor({ state: 'hidden' });
        assert.equal(await input.inputValue(), 'Searchable');
      }
      await row.press('Shift+F10');
      await move.press('ArrowRight');
      await page.getByRole('menuitem', { name: 'Design /projects/design', exact: true }).press('Enter');
      assert.deepEqual(JSON.parse(await page.locator('body').getAttribute('data-moved-session')),
        ['fixture-0', { kind: 'project', workingDir: '/projects/design' }]);
      await page.getByRole('menu').first().waitFor({ state: 'detached' });
      await input.focus();
      await page.keyboard.press('Escape');
      await input.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: await ui.t('ccAgent.search.open'), exact: true }).click();
      assert.equal(await input.inputValue(), '');
      return;
    }
    if (ui.case === 'project-menu') {
      const task = page.locator('[data-session-id="fixture-0"] button').first();
      const move = page.getByRole('menuitem', { name: await ui.t('ccAgent.sidebar.sessionMenu.moveToProject'), exact: true });
      const design = page.getByRole('menuitem', { name: 'Design /projects/design', exact: true });
      await task.press('Shift+F10');
      await move.press('ArrowRight');
      await design.waitFor();
      assert.equal(await page.getByRole('menuitem', { name: 'Design /old/design', exact: true }).count(), 1);
      for (const action of ['newProject', 'moveToDialogue']) {
        const label = await ui.t('ccAgent.sidebar.sessionMenu.' + action);
        assert.equal(await page.getByRole('menuitem', { name: label, exact: true }).count(), 1);
      }
      assert.equal(await page.getByRole('menuitem', { name: 'Research' }).getAttribute('aria-disabled'), 'true');
      assert.equal(await page.getByRole('menuitem', { name: 'Missing' }).count(), 0);
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => document.activeElement === document.querySelector('[data-session-id="fixture-0"] button'));
      assert.equal(await page.locator('body').getAttribute('data-moved-session'), null);
      await task.click({ button: 'right', position: { x: 80, y: 16 } });
      await move.press('ArrowRight');
      await design.press('Enter');
      assert.deepEqual(JSON.parse(await page.locator('body').getAttribute('data-moved-session')),
        ['fixture-0', { kind: 'project', workingDir: '/projects/design' }]);
      await task.press('Shift+F10');
      await move.press('ArrowRight');
      await design.waitFor();
      return;
    }
    if (ui.case === 'context-menu') {
      const companionRow = page.locator('[data-session-id="fixture-companion"]');
      await companionRow.click({ button: 'right', position: { x: 60, y: 16 } });
      assert.equal(await page.getByRole('menu').count(), 0, 'companion canonical chat does not open task menu');

      const taskRow = page.locator('[data-session-id="fixture-0"]');
      await taskRow.click({ button: 'right', position: { x: 80, y: 16 } });
      const menu = page.getByRole('menu');
      await menu.waitFor();
      for (const key of [
        'ccAgent.sidebar.sessionMenu.pin',
        'ccAgent.sidebar.sessionMenu.rename',
        'ccAgent.sidebar.sessionMenu.copySessionLink',
        'ccAgent.sidebar.sessionMenu.openInNewWindow',
        'ccAgent.sidebar.sessionMenu.archived',
        'ccAgent.sidebar.sessionMenu.delete',
      ]) {
        const item = menu.getByRole('menuitem', { name: await ui.t(key), exact: true });
        assert.equal(await item.count(), 1, `task menu shows ${key}`);
      }
      assert.equal(
        await page.locator('body').getAttribute('data-selected-session'),
        null,
        'right-clicking a search result must not trigger navigation',
      );
      return;
    }
    const row = page.locator('[data-session-id="fixture-1"]');
    if (ui.case === 'default') {
      const marks = page.locator('[data-session-id="fixture-0"] mark');
      const highlighted = await marks.evaluateAll(nodes => nodes
        .filter(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')
        .map(node => node.textContent));
      assert(highlighted.includes('Search'), 'the matching title prefix has a visible background');
      assert(highlighted.includes('search'), 'the matching part of the project path is highlighted');
    }
    const box = await row.locator('span.truncate').boundingBox();
    assert(box && box.width >= 96, 'title keeps readable width');
    assert(await row.evaluate(el => el.scrollWidth <= el.clientWidth), 'row does not overflow');
    await row.getByRole('button').click();
    assert.equal(await page.locator('body').getAttribute('data-selected-session'), 'fixture-1');
  },
};
