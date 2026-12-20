import { isIpcError } from '../../desktop/src/shared/ipc-errors.js';
import { startIsolatedStorage } from './isolated-storage.js';

if (!process.send || process.argv.length !== 2) throw new Error('须通过隔离测试入口启动');

const runtime = startIsolatedStorage();
let stopping = false;

function reply(message: object) {
  if (process.connected) process.send?.(message, error => { if (error) stop(); });
}

function stop() {
  if (stopping) return;
  stopping = true;
  void runtime.stop().then(() => reply({ type: 'stopped' }), () => {
    process.exitCode = 1;
    reply({ type: 'error', code: 'INTERNAL' });
  }).finally(() => { if (process.connected) process.disconnect(); });
}

process.once('disconnect', stop);
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
process.on('message', (message: unknown) => {
  if (stopping) return;
  if (!message || typeof message !== 'object' || !('type' in message)) {
    reply({ type: 'error', code: 'INVALID_PARAMS' });
    return;
  }
  if (message.type === 'stop' && Object.keys(message).length === 1) return stop();
  if (message.type !== 'scan' || !('input' in message) || Object.keys(message).length !== 2) {
    reply({ type: 'error', code: 'INVALID_PARAMS' });
    return;
  }
  void runtime.scan(message.input).then(result => {
    if (!stopping) reply({ type: 'preview', result });
  }, error => {
    if (!stopping) reply({ type: 'error', code: isIpcError(error) ? error.code : 'INTERNAL' });
  });
});
if (process.connected) reply({ type: 'ready', schema: runtime.schema });
else stop();
