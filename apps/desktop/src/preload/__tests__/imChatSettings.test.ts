import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

import ts from 'typescript';
import { expect, it, vi } from 'vitest';

// Use the same executable preload extraction as ghostPanelMedia.test.ts.
// Keep the actual IPC calls and patch validation, without launching Electron.
function bridge() {
  const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn() });
  const source = readFileSync(new URL('../preload.ts', import.meta.url), 'utf8');
  const ast = ts.createSourceFile('preload.ts', source, ts.ScriptTarget.Latest, true);
  let block: ts.ObjectLiteralExpression | undefined;
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === 'maker' &&
      ts.isObjectLiteralExpression(node.initializer)) block = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (!block) throw new Error('Missing maker bridge');
  const methods = block.properties.filter(item => item.name?.getText(ast).includes('imChatSettings'));
  const compiled = ts.transpileModule('const api = {' + methods.map(m => m.getText(ast)).join(',') + '}', {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const api = new Function('ipcRenderer', compiled + '\nreturn api;')(ipcRenderer) as Window['electronAPI']['maker'];
  return { ipcRenderer, api };
}


it('exposes explicit group grants, resume and Feishu video without forwarding arbitrary patches', async () => {
  const { ipcRenderer, api } = bridge();
  expect(Object.keys(api).sort()).toEqual(['imChatSettingsList', 'imChatSettingsResumeMembers', 'imChatSettingsSet']);
  await api.imChatSettingsList('feishu', { refresh: true });
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:list', 'feishu', { refresh: true, summary: false });
  await api.imChatSettingsSet('wecom', 'group', { members: false }, null);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:set', 'wecom', 'group', { members: false }, null);
  await api.imChatSettingsSet('feishu', 'group', { receiveTopicVideos: true }, '项目组');
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:set', 'feishu', 'group', { receiveTopicVideos: true }, '项目组');
  await expect(api.imChatSettingsSet('wecom', 'group', { receiveTopicVideos: true }, null)).rejects.toThrow();
  await api.imChatSettingsSet('feishu', 'group', { members: true }, null);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:set', 'feishu', 'group', { members: true }, null);
  await api.imChatSettingsSet('wecom', 'group', { memberLimit: 30 }, null);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:set', 'wecom', 'group', { memberLimit: 30 }, null);
  await api.imChatSettingsResumeMembers('wecom', 'group', '项目组');
  expect(ipcRenderer.invoke).toHaveBeenCalledWith('maker:im-chat-settings:resume-members', 'wecom', 'group', '项目组');
  await expect(api.imChatSettingsSet('feishu', 'group', { members: 'yes' } as never, null)).rejects.toThrow();
  await expect(api.imChatSettingsSet('feishu', 'group', { members: false, receiveTopicVideos: true }, null)).rejects.toThrow();
  await expect(api.imChatSettingsSet('feishu', 'group', { permissionMode: 'auto' }, null)).rejects.toThrow();
  expect(ipcRenderer.invoke).toHaveBeenCalledTimes(6);
});
