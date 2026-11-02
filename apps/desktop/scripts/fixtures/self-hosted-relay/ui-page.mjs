import assert from 'node:assert/strict';

export default {
  name: 'self-hosted-relay', entry: './fixture.tsx', viewport: { width: 760, height: 850 },
  real: 'RelayServicePanel、useSelfHostedRelayState、表单校验、加入取消、配对审批、五语言及主题',
  notCovered: 'IPC 为内存合同；旧设备与 SSH 子面板被替代；无真实账号、安全存储、网络、SSH 或手机扫码',
  stubs: {
    'src/renderer/contexts/AuthContext': `export const useAuth=()=>({mode:'cloud'});`,
    'src/renderer/hooks/useDeviceLinkSettings': `export const useDeviceLinkSettings=()=>({devices:[]});`,
    'src/renderer/components/settings/MyDevicesPanel': `export const MyDevicesPanel=()=>null;`,
    'src/renderer/components/settings/RemoteDesktopSetting': `export const RemoteDesktopSetting=()=>null;`,
    'src/renderer/components/settings/RemoteSection': `export const RemoteSection=()=>null;`,
  },
  cases: {
    settings: { about: '真实设置父页面点击展开中转入口' },
    'settings-search': { about: '真实搜索元数据与设置导航自动展开中转' },
    default: { about: '官方中转与三个自建入口' },
    host: { about: '本机中转端口校验与启用' },
    join: { about: '加入等待与取消' },
    owner: { about: '主人查看并审批新设备' },
    failed: { about: 'SSH 部署证书失败提示' },
  },
  async ready(page) {
    const kind = await page.evaluate(() => window.__uiPage.ctx.case);
    if (kind.startsWith('settings')) await page.getByRole('heading').first().waitFor();
    else await page.locator('main').getByText('OLUME', { exact: false }).first().waitFor();
  },
  async check(page, ui) {
    const k = 'settings.remoteControl.relay';
    const main = page.locator('main').last();
    assert.ok(!(await main.innerText()).includes('Cindy'));
    const button = async (key) => page.getByRole('button', { name: await ui.t(`${k}.${key}`), exact: true });
    if (ui.case.startsWith('settings')) {
      const section = page.locator('#settings-search-target-remote-relay');
      const toggle = section.getByRole('button').first();
      if (ui.case === 'settings') {
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await toggle.click();
      }
      assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
      await (await button('actions.host')).waitFor();
      await ui.capture('entry');
    } else if (ui.case === 'host') {
      await (await button('actions.host')).click();
      const port = page.getByRole('textbox', { name: await ui.t(`${k}.host.port`), exact: true });
      await port.fill('80');
      assert.equal(await (await button('host.start')).isEnabled(), false);
      await port.fill('47820');
      await ui.capture('host-form');
      await (await button('host.start')).click();
      await (await button('actions.editHost')).waitFor();
    } else if (ui.case === 'join') {
      await (await button('actions.join')).click();
      await page.getByRole('textbox').fill('olume://relay/join?fixture=synthetic');
      await (await button('join.submit')).click();
      await page.getByText('654321', { exact: true }).waitFor();
      await ui.capture('waiting');
      await (await button('join.cancel')).click();
      assert.equal(await page.getByText('654321', { exact: true }).count(), 0);
    } else if (ui.case === 'owner') {
      await (await button('requests.approve')).waitFor();
      await ui.capture('approval');
      await (await button('requests.approve')).click();
      assert.equal(await page.getByText('123456', { exact: true }).count(), 0);
    }
  },
};
