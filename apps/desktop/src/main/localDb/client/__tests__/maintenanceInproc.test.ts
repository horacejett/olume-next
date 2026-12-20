import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => {
      if (name !== 'userData') throw new Error(`unexpected app.getPath(${name})`);
      const dir = process.env.XDT_DB_SCAN_TEST_USER_DATA;
      if (!dir) throw new Error('XDT_DB_SCAN_TEST_USER_DATA is not set');
      return dir;
    },
    isPackaged: true,
    exit: vi.fn(),
  },
  BrowserWindow: {
    getAllWindows: () => [],
  },
  dialog: {
    showMessageBoxSync: vi.fn(),
  },
}));

const INIT_SQL = `
CREATE TABLE migration_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE migration_history (
  seq INTEGER PRIMARY KEY,
  file_name TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);
CREATE TABLE task_tags (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  name_customized INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL,
  favorite_order INTEGER,
  sort_order INTEGER,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE session_task_tags (
  session_id TEXT NOT NULL,
  tag_id TEXT NOT NULL,
  PRIMARY KEY (session_id, tag_id)
);
`;

describe('进程内预览损坏保护', () => {
  let previousResourcesPath: string | undefined;

  afterEach(async () => {
    const { closeDb } = await import('../../index.js');
    closeDb();
    if (previousResourcesPath === undefined) {
      Reflect.deleteProperty(process, 'resourcesPath');
    } else {
      Object.defineProperty(process, 'resourcesPath', {
        configurable: true,
        value: previousResourcesPath,
      });
    }
    previousResourcesPath = undefined;
    delete process.env.XDT_DB_INPROC;
    const userDataDir = process.env.XDT_DB_SCAN_TEST_USER_DATA;
    delete process.env.XDT_DB_SCAN_TEST_USER_DATA;
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
  });

  it('进程内扫描发现损坏后跳过关闭前的优化，换号后的健康库仍可用', async () => {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xdt-db-inproc-'));
    const drizzleDir = path.join(userDataDir, 'drizzle');
    fs.mkdirSync(drizzleDir);
    fs.writeFileSync(path.join(drizzleDir, '0000_init.sql'), INIT_SQL, 'utf-8');
    process.env.XDT_DB_SCAN_TEST_USER_DATA = userDataDir;
    process.env.XDT_DB_INPROC = 'true';
    previousResourcesPath = process.resourcesPath;
    Object.defineProperty(process, 'resourcesPath', {
      configurable: true,
      value: userDataDir,
    });

    const { createDbClient } = await import('../DbClient.js');
    const client = await createDbClient({ userId: `inproc-test-${Date.now()}` });
    const { closeDb, getRawDb } = await import('../../index.js');
    const pragma = vi.spyOn(getRawDb(), 'pragma');
    try {
      await client.withMaintenanceRead!(async report => report());
      await expect(client.query('SELECT 1')).rejects.toMatchObject({ code: 'DB_TRANSPORT_NOT_SENT' });
      expect(() => getRawDb()).toThrow(expect.objectContaining({ code: 'SQLITE_CORRUPT' }));
      await client.dispose();
      closeDb();
      expect(pragma).not.toHaveBeenCalledWith('optimize');
      const next = await createDbClient({ userId: 'next-owner' });
      try {
        await expect(next.queryOne('SELECT 1 AS n')).resolves.toEqual({ n: 1 });
      } finally {
        await next.dispose();
      }
    } finally {
      pragma.mockRestore();
      await client.dispose();
    }
  });
});
