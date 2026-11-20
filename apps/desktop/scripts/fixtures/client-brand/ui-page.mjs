import assert from 'node:assert/strict';

export default {
  name: 'client-brand', entry: './client-brand-fixture.tsx', viewport: { width: 1040, height: 760 },
  real: '已存工具记录生产投影、AgentActionRow、MyDevicesPanel、ConnectProviderCard、RetiredFeatureDetail、ProviderLogoMark、ModelIconMark、OlumeMark、主题和五语言资源',
  notCovered: '合成设置与模型目录；不验证远端连接、登录、安装插件或写入用户数据',
  stubs: {
    'src/renderer/hooks/useProviderOnboarding': `export const useProviderOnboarding=()=>({visible:true,authMode:'cloud',xdProvider:null,detectedRows:[],primaryRows:[],moreRows:[]});`,
    'src/renderer/hooks/useSignInToCindy': `export const useSignInToCindy=()=>()=>{throw new Error('禁止登录');};`,
  },
  cases: {
    'stored-tools': { about: '原始旧工具身份的已存记录按 OLUME 显示，执行身份不变' },
    marks: { about: '正式模型服务各尺寸圆环及第三方标志' },
    default: { about: '无供应商名称时使用本地默认品牌' },
    devices: { about: '本机 OLUME、远端版本与原样保留的用户设备名' },
    retired: { about: '已退役内置功能的 OLUME 插件引导' },
  },
  async check(page) {
    const kind = await page.evaluate(() => window.__uiPage.ctx.case);
    const content = await page.locator('main').innerText();
    assert.ok(content.includes('OLUME'));
    if (kind === 'stored-tools') {
      const names = await page.evaluate(() => window.__uiPage.ctx.data);
      const expected = ['mcp:cindy_scheduler:list_tools', 'dynamic:cindy:ask_user_question', 'cindy_mcp_list_tools'];
      assert.deepEqual(names.persistedToolNames, expected);
      assert.deepEqual(names.projectedToolNames, expected);
      const rendered = content.toLowerCase();
      assert.ok(rendered.includes('olume_scheduler'));
      assert.ok(rendered.includes('olume · ask user question'));
      assert.ok(rendered.includes('olume_mcp_list_tools'));
      assert.ok(!rendered.includes('cindy'));
      assert.ok(!rendered.includes('xdt'));
    } else if (kind === 'marks') {
      const images = await page.locator('main img').evaluateAll(nodes => nodes.map(image => ({
        loaded: image.complete && image.naturalWidth > 0,
        width: image.getBoundingClientRect().width, height: image.getBoundingClientRect().height,
      })));
      assert.equal(images.length, 6);
      for (const image of images) {
        assert.ok(image.loaded);
        assert.ok(Math.abs(image.width - image.height) < 0.1);
      }
      assert.equal(await page.locator('main svg').count(), 3);
    } else if (kind === 'devices') {
      assert.ok(content.includes('Cindy — 用户设备名'));
      assert.ok(content.includes('OLUME 0.0.15'));
      assert.ok(content.includes('v0.1.115'));
    } else assert.ok(!content.includes('Cindy'));
  },
};
