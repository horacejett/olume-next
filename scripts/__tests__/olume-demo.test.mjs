import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoLaunchOptions } from '../olume-demo.mjs';

// 生产入口：demoLaunchOptions。演示必须隔离宿主凭证/设备；既有 restart 测试不覆盖此入口。
// 最小失败输入：继承正式 profile 或 --shared；unit，不启动应用、不读取真实用户环境。
test('演示只接受显式同区启动，拒绝共享或 CDN 覆写', () => {
  for (const argv of [[], ['--region=dev'], ['--region=cn', '--shared'], ['--region=global', '--endpoints-cdn']]) {
    assert.throws(() => demoLaunchOptions(argv, {}));
  }
});
test('两区均生成独立 profile、新设备名和凭证隔离参数', () => {
  for (const region of ['cn', 'global']) {
    const { args, env } = demoLaunchOptions([`--region=${region}`], {
      PATH: '/synthetic/bin', XDT_USER_DATA_DIR: '/synthetic/production', XDT_DEVICE_ID_OVERRIDE: 'old',
      XDT_ENDPOINTS_CDN: '1', OPENAI_API_KEY: 'fake-secret', ANTHROPIC_AUTH_TOKEN: 'fake-secret',
      CODEX_HOME: '/synthetic/credentials', VITE_ENDPOINT_MANIFEST_BASE_URL: 'https://invalid.example',
    });
    assert.deepEqual(args, ['--wait-ready', `--region=${region}`, '--isolated=olume-demo-20261029', '--isolated-auth', '--passive']);
    assert.deepEqual(env, { PATH: '/synthetic/bin', OLUME_DEMO_DEVICE_NAME: `OLUME Demo PC${region === 'cn' ? ' CN' : ''}`, XDT_CDP_PORT: '9339' });
  }
});
