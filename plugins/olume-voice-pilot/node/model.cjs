'use strict';

// 0.0.63 的宿主只收单行 1 MiB 以内的 JSON-RPC，并且禁止反向 RPC。
// 通过本插件独享的通知通道交给逻辑页，不把图像、提示或回复写入状态、参数或日志。
const maxImage = 512 * 1024;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function validJPEG(value) {
  if (value === '') return true;
  if (typeof value !== 'string' || value.length > Math.ceil(maxImage / 3) * 4) return false;
  const buffer = Buffer.from(value, 'base64');
  return (
    buffer.length <= maxImage &&
    buffer.length > 4 &&
    buffer[0] === 255 &&
    buffer[1] === 216 &&
    buffer[2] === 255 &&
    buffer.at(-2) === 255 &&
    buffer.at(-1) === 217 &&
    buffer.toString('base64') === value
  );
}

function createModelBridge(sessionId, stdin, notify, timeout) {
  let pending;
  const seen = new Set();

  function write(id, result) {
    if (!stdin.destroyed) stdin.write(JSON.stringify({ type: 'modelResult', id, ...result }) + '\n');
  }

  function cancel(id = pending?.id) {
    if (!pending || id !== pending.id) return;
    clearTimeout(pending.timer);
    pending = undefined;
    notify('pilot/cancelModel', { sessionId, id });
  }

  function receive({ type, id, prompt, jpeg, kind }) {
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('invalid');
    if (type === 'cancelModel') return cancel(id);
    if (type !== 'model' || seen.has(id)) throw new Error('invalid');
    seen.add(id);
    if (pending) return write(id, { error: '正在处理上一条指令，请稍后再试。' });
    if (
      !['plan', 'check'].includes(kind) ||
      typeof prompt !== 'string' ||
      !prompt.trim() ||
      prompt.length > 31_000 ||
      !validJPEG(jpeg)
    ) {
      return write(id, { error: '画面或指令过大，或格式不受支持。请缩小窗口或缩短指令后重试。' });
    }
    const timer = setTimeout(() => {
      if (pending?.id !== id) return;
      cancel(id);
      write(id, { error: '模型响应超时，本次操作已取消。' });
    }, timeout);
    timer.unref();
    pending = { id, timer };
    notify('pilot/model', { sessionId, id, kind, prompt, jpeg });
  }

  function resolve({ sessionId: owner, id, text, error }) {
    if (owner !== sessionId || !pending || pending.id !== id) return false;
    const ok = typeof text === 'string' && text.length > 0 && text.length <= 16_384 && error === undefined;
    if (!ok && !(typeof error === 'string' && error.length > 0 && error.length <= 200 && text === undefined))
      return false;
    clearTimeout(pending.timer);
    pending = undefined;
    write(id, ok ? { text } : { error });
    return true;
  }
  return { receive, resolve, cancel };
}

module.exports = { createModelBridge };
