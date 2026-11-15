import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectGatewayTransition, inspectH5Transition } from './check-domestic-gateway-transition.mjs';

const baseline = {
  OLUME_ACCOUNT_REGION: 'cn',
  OLUME_ACCOUNT_PUBLIC_URL: 'https://c.olume.cn',
  OLUME_ACCOUNT_HOST: '127.0.0.1',
  OLUME_ACCOUNT_PORT: '8787',
  OLUME_ACCOUNT_DATA_DIR: '/var/lib/olume-cloud/data',
  OLUME_ACCOUNT_SIGNING_KEY: 'synthetic-signing',
  OLUME_ACCOUNT_STORAGE_KEY: 'synthetic-encryption',
  OLUME_GATEWAY_MODE: 'disabled',
};
const identity = {
  ...baseline,
  OLUME_GATEWAY_MODE: 'identity-only',
  OLUME_GATEWAY_URL: 'https://api.olume.cn',
  OLUME_GATEWAY_DEPLOYMENT_ID: 'cn-fixture',
};
const models = {
  ...identity,
  OLUME_GATEWAY_MODE: 'new-api',
  OLUME_MODEL_CATALOG_FILE: '/private/catalog.json',
};

test('同一国内身份、存储和部署支持分阶段启用及退回仅身份', () => {
  assert.equal(inspectGatewayTransition(baseline, identity), null);
  assert.equal(inspectGatewayTransition(identity, models), null);
  assert.equal(inspectGatewayTransition(models, identity), null);
  assert.equal(inspectGatewayTransition(baseline, models), 'UNSUPPORTED_TRANSITION');
  assert.equal(inspectGatewayTransition(identity, baseline), 'UNSUPPORTED_TRANSITION');
  const withoutPort = { OLUME_ACCOUNT_PORT: undefined };
  assert.equal(inspectGatewayTransition({ ...baseline, ...withoutPort }, { ...identity, ...withoutPort }), null);
});

test('切换网关时保留在用 issuer、数据、签名和其他服务配置', () => {
  for (const key of ['OLUME_ACCOUNT_PUBLIC_URL', 'OLUME_ACCOUNT_DATA_DIR', 'OLUME_ACCOUNT_SIGNING_KEY',
    'OLUME_ACCOUNT_STORAGE_KEY', 'OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY', 'OLUME_TURN_CONFIG_FILE']) {
    assert.equal(inspectGatewayTransition(identity, { ...models, [key]: 'changed' }), 'BASELINE_CONFIGURATION_CHANGED');
  }
});

test('固定国内服务与唯一已批准的 New API 根地址', () => {
  for (const value of ['https://api.olume.ai', 'https://api.olume.com', 'http://127.0.0.1:8788']) {
    assert.equal(inspectGatewayTransition(baseline, { ...identity, OLUME_GATEWAY_URL: value }),
      'DOMESTIC_GATEWAY_REQUIRED');
  }
  const outside = { OLUME_ACCOUNT_PUBLIC_URL: 'https://unapproved.example' };
  assert.equal(inspectGatewayTransition({ ...baseline, ...outside }, { ...identity, ...outside }),
    'DOMESTIC_BASELINE_REQUIRED');
  assert.equal(inspectGatewayTransition(identity, { ...models, OLUME_GATEWAY_DEPLOYMENT_ID: 'different' }),
    'GATEWAY_IDENTITY_CHANGED');
});

test('模型目录只在模型阶段准备，并使用绝对路径', () => {
  assert.equal(inspectGatewayTransition(baseline, { ...identity, OLUME_MODEL_CATALOG_FILE: '/private/catalog.json' }),
    'MODEL_CATALOG_PHASE_MISMATCH');
  assert.equal(inspectGatewayTransition(identity, { ...models, OLUME_MODEL_CATALOG_FILE: 'relative-catalog.json' }),
    'MODEL_CATALOG_PHASE_MISMATCH');
});

const callbackKey = 'OLUME_ACCOUNT_WEB_CALLBACK_URL';
const callback = 'https://h5.olume.cn/auth/callback';

test('同一国内配置可以单独启用正式 H5 和回退，保留网关阶段', () => {
  for (const config of [baseline, identity, models]) {
    const enabled = { ...config, [callbackKey]: callback };
    assert.equal(inspectH5Transition(config, enabled), null);
    assert.equal(inspectH5Transition(enabled, config), null);
    assert.equal(inspectH5Transition(enabled, { ...config, [callbackKey]: '' }), null);
  }
  assert.equal(inspectH5Transition(baseline, baseline), 'DOMESTIC_H5_CALLBACK_TRANSITION_REQUIRED');
});

test('H5 回跳必须完全一致，且账号状态、网关和其他设置不能随之改动', () => {
  const enabled = { ...baseline, [callbackKey]: callback };
  for (const value of ['https://h5.olume.ai/auth/callback', 'https://pilot-h5.olume.cn/auth/callback',
    'https://h5.olume.cn/auth/callback#fragment', 'https://h5.olume.cn/auth/callback?x=1']) {
    assert.equal(inspectH5Transition(baseline, { ...enabled, [callbackKey]: value }),
      'DOMESTIC_H5_CALLBACK_TRANSITION_REQUIRED');
  }
  for (const key of ['OLUME_ACCOUNT_SIGNING_KEY', 'OLUME_ACCOUNT_DATA_DIR', 'OLUME_GATEWAY_MODE',
    'OLUME_TURN_CONFIG_FILE']) {
    assert.equal(inspectH5Transition(baseline, { ...enabled, [key]: 'changed' }), 'BASELINE_CONFIGURATION_CHANGED');
  }
  const migration = { OLUME_ACCOUNT_MIGRATE_V1_FROM: '/tmp/archive' };
  assert.equal(inspectH5Transition({ ...baseline, ...migration }, { ...enabled, ...migration }),
    'DOMESTIC_BASELINE_REQUIRED');
  assert.equal(inspectGatewayTransition(baseline, { ...identity, [callbackKey]: callback }),
    'BASELINE_CONFIGURATION_CHANGED');
});


test('即使经符号链接运行，也执行离线预检', { skip: process.platform === 'win32' }, (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'olume-cloud-check-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const link = path.join(root, 'check.mjs');
  symlinkSync(fileURLToPath(new URL('./check-domestic-gateway-transition.mjs', import.meta.url)), link);
  const result = spawnSync(process.execPath, [link, '--h5-callback'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).status, 'blocked');
});
