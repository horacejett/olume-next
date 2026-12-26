import { readBotWorkCounts } from './companion-cloud/execution-preflight.ts';
import { migrateBotStorage } from './companion-cloud/storage-migration.ts';

const [, , operation, directory] = process.argv;
try {
  if (process.getuid?.() === 0 || process.argv.length !== 4) throw new Error('BOT_STORAGE_USAGE');
  if (operation === 'work-counts') {
    if (!process.getuid) throw new Error('BOT_STORAGE_USAGE');
    const counts = readBotWorkCounts(directory);
    console.info(JSON.stringify(counts));
    if (Object.values(counts).some(count => count > 0)) process.exitCode = 2;
  } else {
    if (operation !== 'import' && operation !== 'check' && operation !== 'export-rollback')
      throw new Error('BOT_STORAGE_USAGE');
    migrateBotStorage(operation, directory);
    console.info(JSON.stringify({ status: 'ok', operation }));
  }
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (operation === 'work-counts') console.error('BOT 执行计数不可用，不能据此切换。');
  else console.error(code === 'EEXIST'
    ? 'BOT 存储已锁定，或目标文件已存在。'
    : 'BOT 存储操作失败，请核对离线目录、格式及权限。');
  process.exitCode = 1;
}
