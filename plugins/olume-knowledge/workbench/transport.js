let channel;
export async function request(source, operation, params) {
  try {
    const response = await fetch('/wake', { method: 'POST' });
    if (!response.ok || ['off', 'fused', 'crashed'].includes((await response.json()).state)) {
      return { ok: false, error: 'operationFailed' };
    }
  } catch {
    return { ok: false, error: 'operationFailed' };
  }
  channel ??= new BroadcastChannel('olume-knowledge-v1');
  return await new Promise(resolve => {
    const id = crypto.randomUUID();
    const send = () => channel.postMessage({ type: 'request', id, source, operation, params });
    const finish = value => {
      clearInterval(retry);
      clearTimeout(timeout);
      channel.removeEventListener('message', receive);
      resolve(value);
    };
    const receive = ({ data }) => {
      if (data?.id !== id) return;
      if (data.type === 'ack') clearInterval(retry);
      if (data.type === 'result') finish(data.result);
    };
    const retry = setInterval(send, 500);
    const confirm = (operation === 'seal' && params?.directory) || ['createBegin', 'approveLocalOrigin', 'approvePublicOrigin'].includes(operation);
    // 变更先回读文档，再由宿主确认，最后才提交。
    const budget = operation === 'libraryExport' ? 10 * 60_000
      : operation === 'changeFinish' || operation === 'libraryPreview' ? 230_000
      : operation.startsWith('library') ? 110_000 : confirm ? 94_000 : operation === 'createFinish' ? 110_000 : 28_000;
    const timeout = setTimeout(() => finish({ ok: false, error: ['createFinish', 'changeFinish'].includes(operation) ? 'writeUncertain' : 'operationFailed' }), budget);
    channel.addEventListener('message', receive);
    send();
  });
}
