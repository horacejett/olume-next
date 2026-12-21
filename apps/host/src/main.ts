import { isIpcError } from '../../desktop/src/shared/ipc-errors.js';
import { AdmissionError } from './handover-error.js';
import { startIsolatedStorage } from './isolated-storage.js';

const serve = process.argv.length === 3 && process.argv[2] === 'serve' && process.env.OLUME_OBSERVER_ID;
if (!process.send || (!serve && process.argv.length !== 2)) throw new Error('须通过隔离测试入口启动');

function errorCode(error: unknown) {
  return error instanceof AdmissionError || isIpcError(error) ? error.code : 'INTERNAL';
}

type HostRuntime = ReturnType<typeof startIsolatedStorage> | Awaited<ReturnType<typeof import('./lifecycle.js').startLifecycle>>;

async function start(): Promise<HostRuntime | null> {
  try {
    if (process.env.OLUME_TEST_SCOPE === undefined) return startIsolatedStorage();
    const { startLifecycle } = await import('./lifecycle.js');
    return await startLifecycle();
  } catch (error) {
    process.exitCode = 1;
    if (process.connected) {
      process.send?.({ type: 'blocked', code: errorCode(error) }, () => {
        if (process.connected) process.disconnect();
      });
    }
    return null;
  }
}

if (serve) {
  const { serveIsolatedHost } = await import('./serve.js');
  await serveIsolatedHost(serve);
} else {
  const runtime = await start();
  if (runtime) listen(runtime);
}

function listen(runtime: HostRuntime) {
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

  async function dispatch(message: Record<string, unknown>) {
    if (message.type === 'scan' && 'input' in message && Object.keys(message).length === 2) {
      return { type: 'preview', result: await runtime.scan(message.input) };
    }
    if ('handle' in runtime) return runtime.handle(message);
    return { type: 'error', code: 'INVALID_PARAMS' };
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
    void dispatch(message).then(result => {
      if (!stopping) reply(result);
    }, error => {
      if (!stopping) reply({ type: 'error', code: errorCode(error) });
    });
  });
  if (process.connected) reply({
    type: 'ready', schema: runtime.schema, ...('stamp' in runtime ? { stamp: runtime.stamp } : {}),
    ...('resident' in runtime && runtime.resident ? { pid: process.pid, clientProtocol: 1 } : {}),
  });
  else stop();
}
