import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { app } from 'electron';

import { brandExecutableName } from '@cindy/maker-shared/brand-identity';
import { PLUGIN_FILE_EXT, PLUGIN_MIME_TYPE, SHARE_FILE_EXT, SHARE_MIME_TYPE } from '../../shared/fileTypes.js';
import { CURRENT_CINDY_REGION } from '../../shared/brandRegion.js';
import { createLogger } from '../logger.js';

/**
 * 安装版启动时注册当前格式。旧扩展名仍可从应用内导入。
 * 会话分享只注册 MIME，保留现有的拖入、菜单和应用内导入入口。
 */
const log = createLogger('ghosts:file-assoc');
const execFileAsync = promisify(execFile);
const REG_TIMEOUT_MS = 5_000;
const PROG_ID = `${brandExecutableName(CURRENT_CINDY_REGION)}.OlumePlugin`;
const KEY_EXT = `HKCU\\Software\\Classes\\${PLUGIN_FILE_EXT}`;
const KEY_PROG = `HKCU\\Software\\Classes\\${PROG_ID}`;
const KEY_EXT_SHARE = `HKCU\\Software\\Classes\\${SHARE_FILE_EXT}`;

async function regQueryDefault(keyPath: string): Promise<string | null> {
  return regQuery(keyPath, ['/ve']);
}

/** 查命名值(如 Content Type);键或值不存在 → null。 */
async function regQueryNamed(keyPath: string, valueName: string): Promise<string | null> {
  return regQuery(keyPath, ['/v', valueName]);
}

async function regQuery(keyPath: string, selector: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('reg', ['query', keyPath, ...selector], {
      timeout: REG_TIMEOUT_MS,
    });
    const match = stdout.match(/REG_SZ\s+(.+)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null; // 键不存在 / reg.exe 非 0 退出 → 当作未注册
  }
}

async function regSetDefault(keyPath: string, value: string): Promise<void> {
  await execFileAsync('reg', ['add', keyPath, '/ve', '/d', value, '/f'], { timeout: REG_TIMEOUT_MS });
}

async function regSetNamed(keyPath: string, valueName: string, value: string): Promise<void> {
  await execFileAsync('reg', ['add', keyPath, '/v', valueName, '/d', value, '/f'], {
    timeout: REG_TIMEOUT_MS,
  });
}

/** 启动时调用:fire-and-forget,内部吞掉一切失败。 */
export function registerCindyFileAssociation(): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  void (async () => {
    try {
      const exe = process.execPath;
      const command = `"${exe}" "%1"`;
      const commandKey = `${KEY_PROG}\\shell\\open\\command`;
      const upToDate =
        (await regQueryDefault(KEY_EXT)) === PROG_ID &&
        (await regQueryDefault(commandKey)) === command &&
        (await regQueryNamed(KEY_EXT, 'Content Type')) === PLUGIN_MIME_TYPE &&
        (await regQueryNamed(KEY_EXT_SHARE, 'Content Type')) === SHARE_MIME_TYPE;
      if (upToDate) return; // 已注册、扩展名归属自己且指向当前 exe

      await regSetDefault(KEY_EXT, PROG_ID);
      await regSetNamed(KEY_EXT, 'Content Type', PLUGIN_MIME_TYPE);
      await regSetDefault(KEY_PROG, 'OLUME Plugin');
      await regSetDefault(`${KEY_PROG}\\DefaultIcon`, `"${exe}",0`);
      await regSetDefault(commandKey, command);
      await regSetNamed(KEY_EXT_SHARE, 'Content Type', SHARE_MIME_TYPE);
      log.info('registered OLUME file association and MIME types', { exe });
    } catch (err) {
      log.warn('register file association / MIME failed (non-fatal)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
}
