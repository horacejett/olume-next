import { readFileSync } from 'node:fs';
const avatarData = 'data:image/png;base64,' + readFileSync(new URL('../../../src/renderer/assets/olume-symbol.png', import.meta.url)).toString('base64');
export default {
  name:'project-icon-list',entry:'./fixture.tsx',viewport:{width:360,height:420},
  real:'ProjectNode, SessionItem and ProjectSettingsDialog',
  notCovered:'Flat task source labels, full application shell, persisted project settings and device link transport. Example project names and tasks.',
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
    'src/renderer/features/bots/botFollowScopes': {partial: `export const useSessionFollowers = session => session.id === 'demo-0-0' ? [{id:'test', name:'OLUME', avatar:'olumecn://avatar/preset/olume', avatarColor:'blue'}] : [];`},
    'src/renderer/contexts/AuthContext':{partial:'export const useAuth = () => ({dataOwnerId: "fixture", isAuthenticated: false});'}},
  cases: {
    gradient:{data:{avatarData,gradient:true},about:'Sidebar row renders gradient strokes and soft initials'},
    default:{data:{avatarData},about:'Sidebar folders preserve expand/collapse semantics regardless of saved project icon'},
  },
  async ready(page){await page.locator('[data-project-source] img, [data-project-working-dir="local:/Projects/OLUME"] .lucide-folder-open').first().waitFor();},
  async check(page,ui){
    if(ui.case === 'gradient') {
      await page.locator('[data-gradient-icon-row] svg defs stop').first().waitFor({ state: 'attached' });
      if (await page.locator('[data-gradient-icon-row] svg defs stop').count() !== 2)
        throw new Error('Gradient sidebar row did not render both stops');
      await ui.capture('gradient-row');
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
