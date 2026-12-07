import { migrateBotStorage } from './companion-cloud/storage-migration.ts';

try {
  const [, , operation, directory] = process.argv;
  if (process.getuid?.() === 0 || process.argv.length !== 4 ||
      (operation !== 'import' && operation !== 'check' && operation !== 'export-rollback'))
    throw new Error('BOT_STORAGE_USAGE');
  migrateBotStorage(operation, directory);
  console.info(JSON.stringify({ status: 'ok', operation }));
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(code === 'EEXIST'
    ? 'BOT 存储已锁定，或目标文件已存在。'
    : 'BOT 存储操作失败，请核对离线目录、格式及权限。');
  process.exitCode = 1;
}
