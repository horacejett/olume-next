// Copyright 2026 XD Inc. Apache-2.0. makecindy/cindy v0.1.198。
// OLUME 适配 profile-settings.mjs、agent/async-json-settings.ts、assembly/settings-observation.ts。
// 只读写本次隔离实例的固定文件，沿用独立 Host 的排他写入租约，不加载 Electron 或账户设置。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renameSyncWithRetry } from '../../desktop/src/main/utils/atomicWriteFile.js';
import { requireBoolean, requireObject, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';
import { coerceLayout } from '../../desktop/src/shared/layoutTree.js';
import { appearanceSnapshot, applyAppearancePatch, resetAppearanceFields } from './appearanceSettingsCore.js';
import { applyAppShortcutChange, appShortcutSnapshot } from './app-shortcuts-change.js';
import { applySidebarSettingsChange, sidebarSettingsSnapshot, SIDEBAR_MAX_BYTES } from './sidebar-settings-change.js';
import { identity } from './agent/wave4/databaseScanGrants.js';
import { createSettingsOwnership } from './device-link/settingsOwnershipCore.js';
import { CONTROL_MAX_BYTES } from './server.mjs';
import { openMaintenanceDirectory } from './storage/maintenanceDirectory.js';
import { readBoundedFileNoFollowSyncWithStat } from './storage/readBoundedFile.js';

const files = {
  handover: 'host-settings-handover.json',
  appearance: 'appearance-settings.json',
  layout: 'layout.v1.json',
  sidebar: 'sidebar-settings.json',
  shortcuts: 'app-shortcuts.v1.json',
  autoResume: 'interrupted-turn-auto-resume-settings.json',
};
type Section = Exclude<keyof typeof files, 'handover'>;
type SettingFile = keyof typeof files;
// 外观、侧边栏与快捷键沿用对应设置文件边界，其余 JSON 复用本机控制请求边界。
const maxBytes = {
  handover: CONTROL_MAX_BYTES, appearance: 16 * 1024, layout: CONTROL_MAX_BYTES,
  sidebar: SIDEBAR_MAX_BYTES, shortcuts: 64 * 1024, autoResume: CONTROL_MAX_BYTES,
};
type Check = () => void;

// v0.1.206 service.mjs、main.ts。只接入已有持久化和权限控制的本机设置。
const profileWrites = new Map<string, {
  section: Exclude<Section, 'autoResume'>; field?: 'patch' | 'layout' | 'value' | 'overrides';
}>([
  ['/api/settings/appearance/set', { section: 'appearance', field: 'patch' }],
  ['/api/settings/appearance/reset', { section: 'appearance' }],
  ['/api/settings/layout/set', { section: 'layout', field: 'layout' }],
  ['/api/settings/layout/reset', { section: 'layout' }],
  ['/api/settings/sidebar/set', { section: 'sidebar', field: 'value' }],
  ['/api/settings/shortcuts/set', { section: 'shortcuts', field: 'overrides' }],
]);
export const PROFILE_ROUTES: ReadonlySet<string> = new Set(['/api/profile', ...profileWrites.keys()]);

function changed(): never {
  throwIpcError('PRECONDITION_FAILED', '设置文件已更换或无法读取');
}

function revision(stat: fs.BigIntStats | undefined) {
  if (!stat) return null;
  if (!stat.isFile() || !stat.ino || stat.nlink !== 1n) changed();
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].join('/');
}

function inspect(file: string) {
  return revision(fs.lstatSync(file, { bigint: true, throwIfNoEntry: false }));
}

function read(file: string, section: SettingFile) {
  const version = inspect(file);
  if (!version) return { value: undefined, version };
  const data = readBoundedFileNoFollowSyncWithStat(file, maxBytes[section]);
  if (!data || revision(data.stat) !== version) changed();
  let value: unknown;
  try { value = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(data.bytes)); }
  catch { changed(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) changed();
  return { value: value as Record<string, unknown>, version };
}

// 与上游 stageExclusiveFileSync 一样用独占临时文件，重命名前再次校验文件和租约。
function publish(file: string, section: SettingFile, value: object | undefined, check: Check) {
  check();
  if (!value || !Object.keys(value).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  const content = JSON.stringify(value) + '\n';
  if (Buffer.byteLength(content) > maxBytes[section]) throwIpcError('INVALID_PARAMS', '设置超出容量限制');
  const temporary = file + '.' + randomUUID() + '.tmp';
  const fd = fs.openSync(temporary, 'wx', 0o600);
  let original: fs.BigIntStats | undefined;
  try {
    try {
      original = fs.fstatSync(fd, { bigint: true });
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
      original = fs.fstatSync(fd, { bigint: true });
    } finally {
      fs.closeSync(fd);
    }
    const version = revision(original);
    renameSyncWithRetry(temporary, file, false, () => {
      check();
      if (inspect(temporary) !== version) changed();
    });
  } finally {
    const stat = fs.lstatSync(temporary, { bigint: true, throwIfNoEntry: false });
    if (original && stat?.dev === original.dev && stat.ino === original.ino) fs.unlinkSync(temporary);
  }
}

function project(section: Section, value: Record<string, unknown> | undefined) {
  switch (section) {
    case 'appearance': return appearanceSnapshot(value);
    case 'sidebar': return sidebarSettingsSnapshot(value);
    case 'shortcuts': return appShortcutSnapshot(value);
    case 'layout': {
      const result = coerceLayout(value);
      if (value && result.fallback) changed();
      return result.layout;
    }
    case 'autoResume':
      if (value && typeof value.enabled !== 'boolean') changed();
      return { enabled: value?.enabled !== false };
  }
}

function update(section: Section, current: Record<string, unknown>, request: Record<string, unknown>, dataOwnerId?: string) {
  if (request.action === 'reset') {
    if (section === 'appearance') return resetAppearanceFields(current, request.fields);
    return undefined;
  }
  switch (section) {
    case 'appearance': return applyAppearancePatch(current, request.value);
    case 'sidebar': return applySidebarSettingsChange(current, request.value, dataOwnerId);
    case 'shortcuts': return applyAppShortcutChange(current, request.value);
    case 'layout': {
      const result = coerceLayout(request.value);
      if (result.fallback) throwIpcError('INVALID_PARAMS', '布局无效');
      return result.layout;
    }
    case 'autoResume':
      return { ...current, enabled: requireBoolean(request.value, 'enabled') };
  }
}

export function createProfileSettings(root: string, verify: Check, controllerPid: number) {
  const original = identity(root, true);
  function checkDirectory() {
    verify();
    if (identity(root, true) !== original) changed();
  }
  function withFile<T>(section: SettingFile, checkOwner: Check, run: (
    value: Record<string, unknown> | undefined, save: (value?: object) => void,
  ) => T) {
    function check() {
      checkDirectory();
      checkOwner();
    }
    check();
    const pin = openMaintenanceDirectory(root);
    try {
      check();
      const file = path.join(pin.path, files[section]);
      const { value, version } = read(file, section);
      function assertCurrent() {
        check();
        if (inspect(file) !== version) changed();
      }
      assertCurrent();
      return run(value, next => publish(file, section, next, assertCurrent));
    } finally { pin.close(); }
  }
  const get = (section: Section, check: Check = () => {}) =>
    withFile(section, check, value => project(section, value));
  function reread() {
    get('appearance');
    get('layout');
    get('sidebar');
    get('shortcuts');
    get('autoResume');
  }
  const ownership = createSettingsOwnership({
    reread,
    // 只通过创建此资料的控制进程握手，不探测外部 PID。失去管道即关停。
    desktopGone: () => false,
  });
  // 仅创建者可通过已鉴权的控制管道暂时接管写入，PID 不由请求指定。
  // 新进程在启动前恢复交接状态。没有匹配的创建者时，不得将异常退出视为主动交还。
  const witness = { pid: controllerPid };
  function verifyHandover(value: Record<string, unknown>) {
    if (value.version !== 1 || value.pid !== controllerPid) changed();
  }
  let handover: ReturnType<typeof ownership.begin> | undefined;
  function restore() {
    withFile('handover', () => {}, value => {
      if (!value) return;
      verifyHandover(value);
      handover = ownership.begin(witness);
      handover.confirm();
    });
  }
  async function transfer(action: 'pause' | 'resume', check: Check) {
    if (action === 'pause' && !handover) {
      const next = ownership.begin(witness);
      try {
        await next.drained;
        withFile('handover', check, (value, save) => {
          if (value) changed();
          save({ version: 1, pid: controllerPid });
        });
        next.confirm();
        handover = next;
      } catch (error) {
        // 创建者还没有拿到成功回执，失败的写入不应阻止其重试。
        next.release('normal');
        throw error;
      }
    } else if (action === 'resume' && handover) {
      // 任一设置损坏，保留磁盘交接标记，确保重启后也不能静默恢复写入。
      try { reread(); } catch { return { writable: false }; }
      withFile('handover', check, (value, save) => {
        if (!value) changed();
        verifyHandover(value);
        save();
      });
      handover.release('normal');
      handover = undefined;
    }
    return { writable: ownership.state() === 'host' };
  }
  async function handle(raw: unknown, check: Check, dataOwnerId?: string) {
    const request = requireObject(raw);
    const { action, section } = request;
    check();
    if (Object.keys(request).length === 1 && (action === 'pause' || action === 'resume')) {
      return transfer(action, check);
    }
    if (section !== 'appearance' && section !== 'autoResume' && section !== 'layout' && section !== 'sidebar' && section !== 'shortcuts') {
      throwIpcError('INVALID_PARAMS', '不支持该设置');
    }
    if ((section === 'sidebar' || section === 'shortcuts') && action === 'reset') {
      throwIpcError('INVALID_PARAMS', '请指定设置操作');
    }
    const allowed = ['action', 'section'];
    if (action === 'set') allowed.push('value');
    else if (action === 'reset' && section === 'appearance') allowed.push('fields');
    if (Object.keys(request).some(key => !allowed.includes(key))) throwIpcError('INVALID_PARAMS', '不支持的设置参数');
    if (action === 'get') return get(section, check);
    if (action !== 'set' && action !== 'reset') throwIpcError('INVALID_PARAMS', '设置操作无效');
    return ownership.hostWrite(async writable => {
      const assertWritable = () => {
        check();
        writable();
        if (fs.lstatSync(path.join(root, files.handover), { throwIfNoEntry: false })) changed();
      };
      return withFile(section, assertWritable, (value, save) => {
        project(section, value);
        const next = update(section, value ?? {}, request, dataOwnerId);
        const result = project(section, next);
        save(next);
        return result;
      });
    });
  }
  async function route(pathname: string, body: Record<string, unknown>, check: Check, dataOwnerId?: string) {
    check();
    if (!body || typeof body !== 'object' || Array.isArray(body)) throwIpcError('INVALID_PARAMS', '设置参数无效');
    if (pathname === '/api/profile') {
      // 交接期间仍可读取。只返回隔离资料的有效值，省略上游 sources 中的本机路径。
      return {
        appearance: get('appearance', check), layout: get('layout', check),
        sidebar: get('sidebar', check), appShortcuts: get('shortcuts', check),
      };
    }
    const write = profileWrites.get(pathname);
    if (!write) throwIpcError('INVALID_PARAMS', '不支持该设置路径');
    const { section, field } = write;
    if (field) {
      if (Object.hasOwn(body, field) && Object.keys(body).length !== 1) {
        throwIpcError('INVALID_PARAMS', '设置参数不能混用包装字段与其他字段');
      }
      return handle({ action: 'set', section, value: body[field] ?? body }, check, dataOwnerId);
    }
    // API 整组复位没有参数，带字段的请求不能当作整组删除。
    if (Object.keys(body).length) throwIpcError('INVALID_PARAMS', '整组复位不接受参数');
    return handle({ action: 'reset', section }, check);
  }
  return {
    handle, restore, route,
    autoResume() {
      try {
        const setting = get('autoResume');
        return 'enabled' in setting && setting.enabled;
      } catch {
        // 损坏时禁止自动启动，保留待处理记录和原文件，仍允许显式领取或取消。
        return false;
      }
    },
  };
}
