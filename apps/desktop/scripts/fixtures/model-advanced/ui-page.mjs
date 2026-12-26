import assert from 'node:assert/strict';
export default {
  name: 'model-advanced', entry:'./model-advanced-fixture.tsx',
  viewport:{width:1000,height:800},
  real:'ModelAdvancedDrawer, ProviderConnectionDialog, buildUnionRows, buildUserProvider, interface/preference writes, themes and translations',
  notCovered:'Account entitlement and live model calls; host context result and speed availability are fixture inputs',
  cases:{
    'decision-connection': { about: 'Manually add a local System One model, then verify the saved protocol' },
    'interface-connection': { about: 'Editing a connection preserves explicit interface choices for all three engines' },
    'interface-codex': { about: 'Codex V6 explicit/automatic interface selection', data: { agent: 'codex', label: 'Codex' } },
    'interface-claude': { about: 'Claude V6 explicit/automatic interface selection', data: { agent: 'claude-code', label: 'Claude Code' } },
    'interface-pi': { about: 'Pi V6 explicit/automatic interface selection', data: { agent: 'pi', label: 'Pi' } },
    'interface-narrow': { about: 'V6 protocol choices in a narrow drawer', data: { agent: 'codex', label: 'Codex' }, viewport: { width: 360, height: 800 } },
    default:{about:'GPT-6 Astra with Codex Ultrafast entitlement'},
    sol:{about:'GPT-6.1 Sol with Codex Ultrafast entitlement'},
    'legacy-sol':{about:'GPT-6 Sol reasoning metadata'},
    unavailable:{about:'Account has not enabled Ultrafast'},
  },
  async check(page,ui) {
    if (ui.case === 'decision-connection') {
      await page.getByLabel(await ui.t('settings.providers.connection.manualModel'), { exact: true }).fill('system-one-local');
      const combo = page.getByRole('combobox', { name: await ui.t('settings.providers.custom.fields.modelType') });
      await combo.press('ArrowDown');
      const name = await ui.t('newChat.modelSelector.category.decision');
      assert.notEqual(name, 'newChat.modelSelector.category.decision');
      await page.getByRole('option', { name, exact: true }).click();
      await page.getByText(await ui.t('settings.providers.connection.manualDecisionHint'), { exact: true }).waitFor();
      await ui.capture('decision-connection');
      await page.getByRole('button', { name: await ui.t('settings.providers.custom.fields.addModel'), exact: true }).click();
      await page.getByRole('button', { name: await ui.t('settings.providers.custom.save'), exact: true }).click();
      await page.waitForFunction(() => window.modelInterfaceWrites.length === 1);
      const saved = await page.evaluate(() => window.modelInterfaceWrites[0]);
      const [model] = saved.runtimes.codex.models;
      assert.equal(model.id, 'system-one-local');
      assert.equal(model.mode, 'evaluation');
      assert.equal(model.nativeApi, 'typesafe-system-one');
      return;
    }
    if (ui.case === 'interface-connection') {
      await page.getByLabel(await ui.t('settings.providers.custom.fields.name'), { exact: true }).fill('Kimi renamed');
      await page.getByRole('button', { name: await ui.t('settings.providers.custom.save'), exact: true }).click();
      await page.waitForFunction(() => window.modelInterfaceWrites.length === 1);
      const saved = await page.evaluate(() => window.modelInterfaceWrites[0]);
      assert.equal(saved.name, 'Kimi renamed');
      for (const agent of ['codex', 'claude-code', 'pi']) {
        const api = agent === 'codex' ? 'openai-completions' : 'anthropic-messages';
        // 配置最终以 JSON 落盘，未赋值的可选键不构成用户覆盖。
        assert.deepEqual(JSON.parse(JSON.stringify(saved.runtimes[agent].models)), [{ id: 'k3.1-pro', name: 'K3.1', interfaceId: `moonshot-kimi-code-${api}` }]);
      }
      return;
    }
    if (ui.case.startsWith('interface-')) {
      const trigger = page.getByRole('button', { name: `${ui.data.label} · ${await ui.t('settings.providers.custom.fields.wireProtocol')}`, exact: true });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      const automatic = page.getByRole('menuitemradio', { name: await ui.t('settings.providers.models.advanced.protocol.automatic'), exact: true });
      await automatic.waitFor();
      assert.equal(await page.getByRole('menuitemradio').count(), 4);
      await ui.capture('interfaces');
      await page.getByRole('menuitemradio', { name: 'Responses', exact: true }).click();
      await page.waitForFunction(() => window.modelInterfaceWrites.length === 1);
      let saved = await page.evaluate(agent => window.modelInterfaceWrites.at(-1).runtimes[agent].models[0], ui.data.agent);
      assert.deepEqual(saved, { id: 'k3.1-pro', name: 'K3.1', interfaceId: 'moonshot-kimi-code-openai-responses' });
      await trigger.click();
      await automatic.click();
      await page.waitForFunction(() => window.modelInterfaceWrites.length === 2);
      saved = await page.evaluate(agent => window.modelInterfaceWrites.at(-1).runtimes[agent].models[0], ui.data.agent);
      assert.deepEqual(saved, { id: 'k3.1-pro', name: 'K3.1', interfaceId: 'auto' });
      await ui.capture('automatic');
      return;
    }
    const ultra=page.getByRole('radio',{name:await ui.t('effortLevels.ultra'),exact:true});
    await ultra.waitFor();
    const clipped=await ultra.evaluate(el=>{
      const group=el.closest('[role=radiogroup]');
      const box=el.getBoundingClientRect(), bounds=group.getBoundingClientRect();
      return box.left<bounds.left || box.right>bounds.right || group.scrollWidth>group.clientWidth+1;
    });
    await ui.capture('initial');
    if(clipped) throw Error('Reasoning options are clipped or require horizontal scrolling');
    await ultra.click();
    if(await ultra.getAttribute('aria-checked')!=='true') throw Error('Ultra default was not saved');
    const speed = page.getByText(await ui.t('newChat.modelSelector.speed.ultrafast'), {exact:true});
    const capability = await speed.locator('..').textContent();
    const expected = ['unavailable', 'legacy-sol'].includes(ui.case) ? 'unsupported' : 'supported';
    if (!capability?.includes(await ui.t(`settings.providers.models.advanced.${expected}`))) {
      throw Error('Ultrafast capability does not match the account');
    }
    await ui.capture('ultra-selected');
  },
};
