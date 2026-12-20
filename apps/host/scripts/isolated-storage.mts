import { launchStorageProbe } from '../src/test-support/launch.js';

if (process.argv.length !== 2) throw new Error('隔离验证不接受外部数据库、账号或启动参数');
const { child, closed } = launchStorageProbe();
let expected = 'ready';
const stop = () => { if (child.connected) child.send({ type: 'stop' }); };
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
const timeout = setTimeout(stop, 30_000);
child.on('message', message => {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== expected) {
    process.exitCode = 1;
    stop();
    return;
  }
  console.log(JSON.stringify(message));
  if (message.type === 'ready') {
    expected = 'preview';
    child.send({ type: 'scan', input: { archiveAgeMonths: '7-days' } });
  } else if (message.type === 'preview') {
    expected = 'stopped';
    stop();
  } else {
    expected = 'closed';
  }
});
try {
  await closed;
  if (expected !== 'closed') throw new Error('隔离 Host 未完成预览或关闭');
} finally {
  clearTimeout(timeout);
}
