import assert from 'node:assert/strict';

export default {
  name: 'plugin-decision-picker',
  entry: './fixture.tsx',
  viewport: { width: 800, height: 760 },
  real: 'PluginModelPickerHost, PluginDecisionModelPickerPopover, UnifiedModelPanel and the selected response',
  notCovered: 'Electron guest embedding, real providers, remote accounts and paid inference',
  stubs: {
    'src/renderer/contexts/AuthContext': {
      partial: 'export function useAuth() { return { deviceId: null, user: null, mode: "local" }; }',
    },
  },
  cases: {
    default: { about: 'Choose an exact model ID from a plugin page' },
    narrow: { about: 'Bottom anchor flips on a narrow panel, user selects the extra option', viewport: { width: 360, height: 740 } },
    remote: { about: 'The late remote result stays separate from its local namesake' },
  },
  async check(page, ui) {
    const item = {
      model: 'chatgpt/foo', providerId: 'example', name: 'Demo Model · Example Provider',
      modelName: 'Demo Model', groupName: 'Example Provider', source: 'own', subscription: false,
      agentKind: 'codex',
    };
    const request = {
      kind: 'decisions', requestId: 'page-fixture', ghostId: 'example-plugin', ghostName: 'Example Plugin',
      expiresAt: Date.now() + 90000, allowRemote: ui.case === 'remote', remoteLoading: ui.case === 'remote',
      pageAnchor: { guestId: 42, rect: { x: 24, y: ui.case === 'narrow' ? 660 : 48, width: 160, height: 36 } },
      extraOptions: [{ id: 'auto', label: 'Auto' }],
      models: [item, { ...item, model: 'foo', modelName: 'Local Model', name: 'Local Model · Example Provider' }],
    };
    await ui.emit('request', request);
    const list = page.getByRole('listbox', { name: await ui.t('newChat.modelSelector.modelListAria') });
    await list.waitFor();
    await list.getByText('Demo Model', { exact: true }).first().waitFor();
    await list.getByText('Local Model', { exact: true }).first().waitFor();
    let choice = { kind: 'model', providerId: 'example', model: 'chatgpt/foo' };
    if (ui.case === 'remote') {
      await ui.emit('request', {
        ...request, remoteLoading: false, models: [...request.models, {
          ...item, source: 'remote', agentDeviceId: 'lab-pc', deviceName: 'Lab',
          modelName: 'Remote Demo', name: 'Remote Demo · Example Provider',
        }],
      });
      await page.getByLabel(await ui.t('newChat.modelSelector.search.placeholderAll')).fill('Remote');
      await list.getByText('Remote Demo', { exact: true }).first().waitFor();
      choice = { ...choice, agentDeviceId: 'lab-pc' };
    }
    await ui.capture('picker');
    if (ui.case === 'narrow') {
      await list.getByText('Auto', { exact: true }).first().click();
      choice = { kind: 'extra', id: 'auto' };
    } else {
      await list.getByText(ui.case === 'remote' ? 'Remote Demo' : 'Demo Model', { exact: true }).first().click();
    }
    await page.locator('body[data-reply]').waitFor();
    const reply = JSON.parse(await page.locator('body').getAttribute('data-reply'));
    assert.deepEqual(reply, { requestId: request.requestId, route: null, options: { decisionChoice: choice } });
    await ui.emit('dismiss', { requestId: request.requestId });
    await list.waitFor({ state: 'hidden' });
  },
};
