import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

// Use the same executable preload extraction as ghostPanelMedia.test.ts.
// Keep the actual IPC calls and unsubscribe functions, without launching Electron.
function bridge() {
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn() });
  const source = readFileSync(new URL('../preload.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('preload.ts', source, ts.ScriptTarget.Latest, true);
  let block: ts.ObjectLiteralExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'botImConnection' &&
      ts.isObjectLiteralExpression(node.initializer)) block = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!block) throw new Error('Missing connection bridge');
  const methods = block.properties.filter(item => item.name?.getText(ast).includes('PersonalReplyTarget'));
  const compiled = ts.transpileModule('const api = {' + methods.map(m => m.getText(ast)).join(',') + '}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const api = new Function('ipcRenderer', compiled + '\nreturn api;')(ipcRenderer) as Window['electronAPI']['botImConnection'];
  return { ipcRenderer, api };
}

it('projects only the target on the personal channel and detaches only its own subscriber', async () => {
  const { ipcRenderer, api } = bridge();
  const state = { channel: 'feishu' as const, companionBotId: 'bot-a' };
  const payload = { ...state, projectDir: '/local', projects: [{ dir: '/local', name: 'Project' }] };
  ipcRenderer.invoke.mockResolvedValue(payload);
  await expect(api.getPersonalReplyTarget!({ channel: 'feishu' })).resolves.toEqual(state);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('imPersonalChannel:get', { channel: 'feishu' });
  await expect(api.setPersonalReplyTarget!(state)).resolves.toEqual(state);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('imPersonalChannel:set-companion', state);
  await expect(api.getPersonalReplyTarget!({ channel: 'wecom' })).rejects.toThrow('PERSONAL_BOT_CHANGED');
  const first = vi.fn();
  const second = vi.fn();
  const closeFirst = api.onPersonalReplyTargetChanged!(first);
  const closeSecond = api.onPersonalReplyTargetChanged!(second);
  ipcRenderer.emit('imPersonalChannel:changed', {}, { ...payload, channel: 'telegram' });
  expect(first).not.toHaveBeenCalled();
  closeFirst();
  ipcRenderer.emit('imPersonalChannel:changed', {}, payload);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledWith(state);
  closeSecond();
  expect(ipcRenderer.listenerCount('imPersonalChannel:changed')).toBe(0);
});
