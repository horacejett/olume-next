import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const avatarData = 'data:image/png;base64,' + readFileSync(new URL('../../../src/renderer/assets/olume-symbol.png', import.meta.url)).toString('base64');
const identifiers = {'cc-agent.sidebar.filter.taskInfo': JSON.stringify({version: 4, fields: ['time', 'harness', 'project', 'teammate']})};
const prFields = ['harness', 'project', 'projectName', 'pr', 'automation'];
const narrowIdentifiers = {'cc-agent.sidebar.filter.taskInfo': JSON.stringify({version: 4, fields: prFields})};

async function setFields(page, fields) {
  await page.evaluate(fields => {
    const key = 'cc-agent.sidebar.filter.taskInfo';
    const newValue = JSON.stringify({version: 4, fields});
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  }, fields);
}

async function visibleBox(locator) {
  return locator.evaluate(node => {
    const {left, top, right, bottom, width, height} = node.getBoundingClientRect();
    const hit = [left + 1, right - 1].every(x =>
      node.contains(document.elementFromPoint(x, top + height / 2)));
    if (!hit || width < 2 || height < 2 || !node.checkVisibility({opacityProperty: true})) throw new Error('标识或标题被遮挡 ' + node.outerHTML.slice(0, 160));
    return {left, top, right, bottom, width, height};
  });
}

// 几何断言要检查静止的省略层，隐藏的跑马灯轨道始终保留全文宽度。
async function checkTitle(row) {
  const title = row.locator('.sidebar-title-marquee__ellipsis');
  const box = await visibleBox(title);
  const em = await title.evaluate(node => parseFloat(getComputedStyle(node).fontSize));
  assert.match(await title.textContent(), /^更新首页/);
  assert.ok(box.width >= 3 * em, '任务标题至少要显示两个汉字和省略号 ' + JSON.stringify(box));
  return box;
}

async function checkRename(page, row, height, capture) {
  await row.locator('.sidebar-title-marquee').dblclick();
  await row.getByRole('textbox').waitFor();
  await page.mouse.move(0, 0);
  await page.getByRole('tooltip').waitFor({state:'hidden'});
  assert.equal((await row.boundingBox()).height, height);
  await capture();
  await page.keyboard.press('Escape');
  await row.locator('.sidebar-title-marquee').waitFor();
  assert.equal((await row.boundingBox()).height, height);
}

async function checkPrRow(row, projectIcon) {
  const title = await checkTitle(row);
  const icon = await visibleBox(projectIcon);
  const pr = await visibleBox(row.getByText('#12345', {exact:true}));
  const bounds = await row.boundingBox();
  assert.ok(pr.right <= bounds.x + bounds.width && pr.bottom <= bounds.y + bounds.height);
  assert.ok(title.bottom <= icon.top || title.right <= icon.left || icon.right <= title.left);
  assert.ok(icon.bottom <= pr.top || icon.right <= pr.left);
  assert.ok(title.bottom <= pr.top || title.right <= pr.left);
  return {title, icon, pr, height: bounds.height};
}

export default {
  name:'project-icon-list',entry:'./fixture.tsx',viewport:{width:360,height:420},
  real:'ProjectNode, SessionEntryList, SessionItem, SessionCard and ProjectSettingsDialog',
  notCovered:'Full application shell, persisted project settings and device link transport. Example project names and tasks.',
  stubs:{
    'src/renderer/contexts/PrRefsContext': {partial: `
      const refs = [{sessionId:'demo-3-0',owner:'example',repo:'desktop',prNumber:12345}];
      export const usePrRefsForSession = id => id === 'demo-3-0' ? refs : [];
      export const usePrStatus = () => ({ok:true,status:'open',unresolvedCount:0});
    `},
    'src/renderer/features/scheduler/lib/scheduleSessionBinding': {
      partial: `const schedules = [{id:'nightly',name:'Nightly build',status:'active',manual:true}];
        export const useSessionBoundSchedules = id => id === 'demo-3-0' ? schedules : [];`,
    },
    'src/renderer/features/bots/botFollowScopes': {partial: `export const useSessionFollowers = session => ['demo-0-0','demo-3-0'].includes(session.id) ? [{id:'test', name:'OLUME', avatar:'olumecn://avatar/preset/olume', avatarColor:'blue'}] : [];`},
    'src/renderer/contexts/AuthContext':{partial:'export const useAuth = () => ({dataOwnerId: "fixture", isAuthenticated: false});'}},
  cases: {
    'resize-list': {data:{avatarData,flat:'list'},storage:narrowIdentifiers,about:'列表任务在窄宽切换后恢复标题、项目来源和完整 PR'},
    'resize-compact': {data:{avatarData,flat:'text'},storage:narrowIdentifiers,about:'紧凑任务在窄宽切换后恢复标题、项目来源和完整 PR'},
    'narrow-list': {data:{avatarData,flat:'list',narrow:true},storage:narrowIdentifiers,viewport:{width:172,height:420},about:'Project icon and pull request stay apart on narrow task cards'},
    'narrow-compact': {data:{avatarData,flat:'text',narrow:true},storage:narrowIdentifiers,viewport:{width:172,height:420},about:'Project icon and pull request stay apart on narrow compact task rows'},
    'minimum-list': {data:{avatarData,flat:'list'},storage:narrowIdentifiers,viewport:{width:144,height:420},about:'At minimum width the PR stays clear and the schedule action is reachable on task cards'},
    'minimum-compact': {data:{avatarData,flat:'text'},storage:narrowIdentifiers,viewport:{width:144,height:420},about:'At minimum width the PR stays clear and the schedule action is reachable on compact rows'},
    flat:{data:{avatarData,flat:'list'},storage:identifiers,about:'Project icons beside source labels on task cards'},
    compact:{data:{avatarData,flat:'text'},storage:identifiers,about:'Project icons beside source labels on compact task rows'},
    gradient:{data:{avatarData,gradient:true},about:'Sidebar row renders gradient strokes and soft initials'},
    default:{data:{avatarData},about:'Sidebar folders preserve expand/collapse semantics regardless of saved project icon'},
  },
  async ready(page){await page.locator('[data-project-source] img, [data-project-working-dir="local:/Projects/OLUME"] .lucide-folder-open').first().waitFor();},
  async check(page,ui){
    const minimumWidth = ui.case.startsWith('minimum-');
    const resizing = ui.case.startsWith('resize-');
    if (minimumWidth || resizing || ui.case.startsWith('narrow-')) {
      const row = page.locator('[data-session-id="demo-3-0"]');
      const source = row.locator('[data-project-source]');
      const projectIcon = source.locator('[data-project-monogram]');
      const schedule = row.getByRole('button', {name:await ui.t('ccAgent.sidebar.scheduleBinding.viewTask')});
      await projectIcon.waitFor();
      await row.getByText('#12345', {exact:true}).waitFor();
      await schedule.click({trial:true});
      await page.mouse.move(0, 0);
      await ui.capture('project-and-pr');
      const initial = await checkPrRow(row, projectIcon);
      const sourceBox = await source.boundingBox();
      assert.ok(initial.icon.right <= sourceBox.x + sourceBox.width);
      if (!resizing) return;

      // 保持窗口宽度不变，只调整侧栏。宽行仍应在同一行展示标题、标识和 PR。
      const sidebar = page.locator('[data-ui-page-subject]');
      const resize = width => sidebar.evaluate((node, width) => {
        node.style.width = width ? width + 'px' : '';
      }, width);
      assert.ok(initial.title.bottom > initial.pr.top && initial.title.top < initial.pr.bottom);
      await resize(144);
      const narrow = await checkPrRow(row, projectIcon);
      assert.ok(narrow.title.bottom <= narrow.pr.top);
      await ui.capture('sidebar-144');
      await page.keyboard.down('Control');
      const ordinal = row.locator('kbd').filter({hasText:'Ctrl+5'});
      await ordinal.waitFor();
      const keyBox = await ordinal.boundingBox();
      assert.ok(keyBox.y >= narrow.title.bottom);
      assert.equal((await row.boundingBox()).height, narrow.height);
      await ui.capture('sidebar-ordinal');
      await schedule.hover();
      await ordinal.waitFor({state:'hidden'});
      await page.keyboard.press('Escape');
      await page.getByRole('tooltip').waitFor({state:'hidden'});
      await ui.capture('sidebar-ordinal-hover');
      await page.keyboard.up('Control');
      await ordinal.waitFor({state:'detached'});
      const more = row.getByRole('button', {name:await ui.t('ccAgent.sidebar.sessionMenu.moreActions')});
      await more.focus();
      await more.click({trial:true});
      await page.keyboard.press('Escape');
      await page.getByRole('tooltip').waitFor({state:'hidden'});
      await checkTitle(row);
      assert.equal((await row.boundingBox()).height, narrow.height);
      await ui.capture('sidebar-actions');
      await more.blur();
      await page.mouse.move(0, 0);

      await checkRename(page, row, narrow.height, () => ui.capture('sidebar-rename'));
      await setFields(page, ['time', 'cost', 'tokens', ...prFields]);
      await row.locator('time').waitFor();
      await ui.capture('sidebar-metadata');
      await visibleBox(row.locator('time'));
      await visibleBox(row.getByText(/240\.0k/));
      const detailed = await checkPrRow(row, projectIcon);
      await schedule.hover();
      assert.equal((await row.boundingBox()).height, detailed.height);
      await checkRename(page, row, detailed.height, () => ui.capture('sidebar-rename-metadata'));
      for (const width of [256, 320, 332, 333, 334, 335, 348, 349, 350, 351, 360]) {
        await resize(width);
        await checkPrRow(row, projectIcon);
        if (width === 256) await ui.capture('sidebar-metadata-256');
      }
      await resize(144);
      await setFields(page, [...prFields, 'teammate']);
      const bot = row.getByTestId('bot-follow-mark');
      await bot.waitFor();
      const botBox = await visibleBox(bot);
      const withBot = await checkPrRow(row, projectIcon);
      assert.ok(withBot.title.right <= botBox.left && botBox.right <= withBot.icon.left);
      await ui.capture('sidebar-bot');
      await setFields(page, ['project', 'automation', 'pr']);
      await source.waitFor({state:'detached'});
      await checkPrRow(row, row.locator('[data-project-monogram]'));
      await ui.capture('sidebar-project');
      await setFields(page, prFields);
      await projectIcon.waitFor();
      // 经过两种行的换行临界点，不能只在固定截图宽度下有标题。
      for (const width of [172, 192, 224, 236, 237, 238, 239]) {
        await resize(width);
        await checkPrRow(row, projectIcon);
      }
      await resize(256);
      const regular = await checkPrRow(row, projectIcon);
      assert.ok(regular.title.bottom > regular.pr.top && regular.title.top < regular.pr.bottom);
      await ui.capture('sidebar-256');
      await resize(null);
      assert.deepEqual(await checkPrRow(row, projectIcon), initial);
      await ui.capture('sidebar-restored');
      return;
    }
    if(ui.case === 'gradient') {
      await page.locator('[data-gradient-icon-row] svg defs stop').first().waitFor({ state: 'attached' });
      if (await page.locator('[data-gradient-icon-row] svg defs stop').count() !== 2)
        throw new Error('Gradient sidebar row did not render both stops');
      await ui.capture('gradient-row');
      return;
    }
    if(ui.case !== 'default' && ui.case !== 'gradient') {
      await page.locator('[data-project-source] img').first().waitFor();
      await page.locator('[data-project-source] [data-project-monogram]').first().waitFor();
      const row = page.locator('[data-session-id="demo-0-0"]');
      const title = row.locator('.sidebar-title-marquee__ellipsis');
      await row.getByTestId('bot-follow-mark').waitFor();
      await ui.capture('project-source-icons');
      const before = await title.boundingBox();
      await page.evaluate(() => {
        const key = 'cc-agent.sidebar.filter.taskInfo';
        const newValue = JSON.stringify({ version: 2, fields: ['time'] });
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
      });
      await row.getByTestId('bot-follow-mark').waitFor({state: 'detached'});
      const after = await title.boundingBox();
      if (await row.locator('[data-project-source], [data-testid="bot-follow-mark"]').count()
          || after.x >= before.x || after.width <= before.width) {
        throw new Error('Hidden identifiers must release both sides of the title: ' + JSON.stringify({before, after}));
      }
      await ui.capture('title-without-identifiers');
      await setFields(page, ['projectName']);
      await row.getByText('OLUME', {exact: true}).waitFor();
      if (await row.locator('[data-project-source] img, [data-project-monogram]').count())
        throw new Error('Project names are independent of project icons');
      await ui.capture('project-names');
      return;
    }

    const row=page.locator('[data-project-working-dir="local:/Projects/OLUME"]');
    await row.locator('[aria-expanded]').first().click();
    await ui.capture('collapsed');
    await row.locator('.lucide-folder').waitFor();
    if(await row.locator('img, [data-project-monogram]').count()) throw new Error('Sidebar must keep folder semantics');
    await row.locator('[aria-expanded]').first().click();
    await page.locator('[data-session-id="demo-0-0"]').waitFor();
    await row.locator('.lucide-folder-open').waitFor();
    await row.locator('[data-project-header]').click({button:'right'});
    await page.getByRole('menuitem', {name:await ui.t('projectSettings.title'),exact:true}).waitFor();
    await ui.capture('project-menu');
    await page.getByRole('menuitem', {name:await ui.t('projectSettings.title'),exact:true}).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: await ui.t('projectSettings.name'), exact: true }).waitFor();
    await ui.capture('project-settings');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.mouse.move(350,410);
  }
};
