// 仅在 test/install 生成的 broker 工作进程内生效。禁止该进程启动任何外部程序。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
if (path.basename(process.argv[1] || '') === 'bootstrap.cjs') {
  const log = process.env.VOICE_PILOT_TEST_GUARD;
  const deny = () => {
    if (log) fs.appendFileSync(log, 'blocked\n');
    throw new Error('测试严禁启动本机助手');
  };
  for (const name of ['exec', 'execFile', 'execSync', 'execFileSync', 'spawn', 'spawnSync', 'fork'])
    cp[name] = deny;
  Object.defineProperty(cp.ChildProcess.prototype, 'spawn', {
    value: deny,
    writable: false,
    configurable: false,
  });
  syncBuiltinESMExports();
  if (log) fs.appendFileSync(log, 'guarded\n');
}
