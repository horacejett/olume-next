import assert from 'node:assert/strict';
export default {
  name: 'account-security',
  entry: './security-fixture.tsx',
  viewport: { width: 1280, height: 800 },
  real: 'UserProfileCard → AccountSecurityDialog, ConfirmDialog, FormField, Input, production i18n/themes',
  notCovered:
    '合成认证/IPC宿主；不启动Electron，不访问真实账户或凭据，不验证原生IPC、云端、safeStorage与系统平台。',
  stubs: {
    'src/renderer/contexts/AuthContext':
      'export const useAuth=()=>({mode:"cloud",isAuthenticated:true,dataOwnerGeneration:1,user:{id:"synthetic-alice",name:"Synthetic Alice",email:"alice@example.invalid",membershipKind:"personal"}});',
    'src/renderer/hooks/useLogout':
      'export const useLogout=()=>({handleLogout:()=>{throw new Error("禁止普通退出");}});',
    'src/renderer/lib/makerChatStore':
      'export const makerChatStore={getRunningSnapshot:()=>new Map(window.__uiPage.ctx.case.startsWith("running-")?[["synthetic-task",{isRunning:true}]]:[])};',
    'src/renderer/components/settings/ProfileEditDialog':
      'export const ProfileEditDialog=()=>null;',
  },
  cases: {
    default: { about: '个人资料卡真实入口、改密表单与错误反馈' },
    sessions: { about: '全部设备退出确认，提交后关闭' },
    unknown: { about: '结果不明只允许本机退出核对，不自动重发' },
    changed: { about: '服务已确认、本机退出失败的恢复' },
    rate: { about: '限流清空密码并显示等待期限' },
    cancel: { about: '关闭表单清空密码且不提交' },
    'recovery-code': { about: '明确声明可用后签发恢复码，一次显示后关闭清除' },
    'running-cancel': { about: '拒绝中断现有任务，不发送安全请求' },
    'running-confirm': { about: '确认中断现有任务后只提交一次' },
  },
  async check(page, ui) {
    const t = (key) => ui.t(`accountSecurity:${key}`);
    await page.getByRole('button', { name: await t('title'), exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    const current = page.getByLabel(await t('currentPassword'), { exact: true });
    await current.fill('SYNTHETIC current password');
    assert.equal(await current.getAttribute('type'), 'password');
    if (ui.case === 'recovery-code') {
      await dialog.getByRole('radio', { name: await t('recoveryCode'), exact: true }).click();
      await current.fill('SYNTHETIC current password');
      await ui.capture('recovery-form');
      await dialog.getByRole('button', { name: await t('issueRecoveryCode'), exact: true }).click();
      const code = dialog.getByLabel(await t('recoveryCode'), { exact: true });
      await code.waitFor();
      assert.equal(await code.inputValue(), 'SYNTHETIC_'.padEnd(43, 'R'));
      await ui.capture('recovery-once');
      await dialog.getByRole('button', { name: await t('close'), exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await code.count(), 0);
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.submitted), 1);
      return;
    }
    if (ui.case === 'sessions') {
      await page.getByRole('radio', { name: await t('revokeSessions'), exact: true }).click();
      await current.fill('SYNTHETIC current password');
    } else {
      await page
        .getByLabel(await t('newPassword'), { exact: true })
        .fill('SYNTHETIC replacement password');
      await page
        .getByLabel(await t('confirmation'), { exact: true })
        .fill('SYNTHETIC replacement password');
    }
    await ui.capture('form');
    if (ui.case === 'cancel') {
      await dialog.getByRole('button', { name: await t('close'), exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.submitted ?? 0), 0);
      return;
    }
    await dialog
      .getByRole('button', {
        name: await t(ui.case === 'sessions' ? 'revokeSessions' : 'changePassword'),
        exact: true,
      })
      .click();
    if (ui.case.startsWith('running-')) {
      const warning = page.getByRole('alertdialog', {
        name: await ui.t('sidebar.accountSwitcher.runningTaskTitle'),
      });
      await warning.waitFor();
      await ui.capture('running-task-warning');
      await warning
        .getByRole('button', {
          name: await ui.t(
            ui.case === 'running-cancel'
              ? 'logic.confirm.cancel'
              : 'sidebar.accountSwitcher.runningTaskConfirm',
          ),
          exact: true,
        })
        .click();
      await warning.waitFor({ state: 'hidden' });
      if (ui.case === 'running-cancel') {
        assert.equal(await current.inputValue(), '');
        assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.submitted ?? 0), 0);
        return;
      }
    }
    if (ui.case === 'sessions' || ui.case === 'running-confirm')
      await dialog.waitFor({ state: 'hidden' });
    else {
      await page.getByRole('alert').waitFor();
      if (ui.case === 'unknown' || ui.case === 'changed') {
        assert.equal(await dialog.locator('input').count(), 0);
        await ui.capture('recovery');
        await dialog.getByRole('button', { name: await t('signOutToCheck'), exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.signedOut), true);
      } else {
        assert.equal(await current.inputValue(), '');
        if (ui.case === 'rate') assert.equal(await current.isDisabled(), true);
      }
    }
    assert.equal(await page.evaluate(() => window.__uiPage.ctx.data.submitted), 1);
  },
};
