// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.206 #24978 的休眠检查。
// 出站类型只由执行电脑合同引用。新增消费者或运行时实现时须复核注册边界。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

test('guest outbound stays dormant without production imports or registration', () => {
  const root = path.join(import.meta.dirname, '..');
  const files = fs.readdirSync(root, { recursive: true }).map(String).filter(file =>
    /\.[cm]?[jt]s$/.test(file) && !file.includes('.test.') && !file.startsWith('test-support') &&
    /provider-share-guest-outbound|providerShareGuestOutboundCore|createProviderShareGuestOutboundCore|createHostShareGuestOutbound/.test(
      fs.readFileSync(path.join(root, file), 'utf8')));
  assert.deepEqual(files, [path.normalize('agent/wave4/providerShareExecutorLinkContract.ts')]);
  for (const file of [...files, 'agent/wave4/providerShareGuestOutboundCore.ts']) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(source, /setInterval|registerHost|hostIpcEntries|hostIpcDomains|REMOTE_AGENT_CHANNEL|device-link\.js'/);
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true },
    });
    assert.equal(outputText.trim(), 'export {};', file);
  }
});
