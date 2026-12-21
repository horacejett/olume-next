import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import codexPackage from '../../../../../../tools/codex-package/latest.json';
import { codexCatalogVersion, configureCodexCatalogBinary } from '../codexCatalogVersion';

const roots: string[] = [];
afterEach(() => {
  configureCodexCatalogBinary(() => undefined);
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture(version: string, entrypoint = 'bin/codex'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-codex-catalog-'));
  roots.push(root);
  fs.writeFileSync(path.join(root, 'codex-package.json'), JSON.stringify({ version, entrypoint }));
  return path.join(root, 'bin', 'codex');
}

describe('桌面 Codex 目录版本', () => {
  it('根据实际选中的运行包读取版本，切换后不复用旧元数据', () => {
    let selected = fixture('0.159.2');
    configureCodexCatalogBinary(() => selected);
    expect(codexCatalogVersion()).toBe('0.159.2');
    selected = fixture('1.0.0');
    expect(codexCatalogVersion()).toBe('1.0.0');
  });

  it('入口错误、版本无效、单文件模式和未选内核都回到随包基线', () => {
    for (const candidate of [fixture('1.0.1', 'other/codex'), fixture('dev'), 'codex', undefined]) {
      configureCodexCatalogBinary(() => candidate);
      expect(codexCatalogVersion()).toBe(codexPackage.version);
    }
  });
});
