// OLUME 本机隔离入口。CLI 持有 daemon 和回收管道，所有数据库访问交给独立 Host。
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { RemoteDaemonServer } from '../../remote-daemon/src/edge/daemonServer.js';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { createDetachedSandbox } from './test-support/detached.js';

const usage = `OLUME 隔离任务
用法  pnpm --silent --filter @olume/host-storage-probe run cli tasks
每行输入一条 JSON 命令。仅使用临时合成资料，退出后清空。不会调用模型。
  {"op":"create","title":"整理测试记录"}
  {"op":"enqueue","text":"核对合成记录"}
  {"op":"queue"}
  {"op":"edit","clientId":"输入编号","text":"核对修订记录"}
  {"op":"remove","clientId":"输入编号"}
  {"op":"list"}
  {"op":"search","query":"记录"}
  {"op":"rename","id":"任务 UUID","title":"新标题"}
  {"op":"tags","request":{"action":"list"}}
  {"op":"preview"}
  {"op":"restart"}
  {"op":"collect"}
还支持 get、archive、restore、jobs、cancel。id 缺省时使用本次最近创建的任务或预览编号。
restart 会让新 Host 接手本次已保存的输入和后台预览。
队列始终暂停。enqueue 自动生成 clientId，也可以指定编号。重复提交同一条待处理输入会保留原文。
list、search 可指定 status 为 active 或 archived，支持 limit。Ctrl+D 退出。`;

async function tasks() {
  if (process.platform === 'win32') throw new Error('Windows 尚未支持隔离 Host 交接');
  const box = createDetachedSandbox();
  const daemon = new RemoteDaemonServer({ rootDir: join(dirname(box.control), 'olume-task-bridge') });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const inputLines = lines[Symbol.asyncIterator]();
  const stop = () => lines.close();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  lines.once('SIGINT', stop);
  try {
    const { instanceId } = await daemon.start();
    function verifiedPid(host: { pid: number }) {
      if (daemon.upstreamPid !== host.pid || host.pid === process.pid) throw new Error('独立 Host 身份不匹配');
      return host.pid;
    }
    let hostPid = verifiedPid(await box.attach(instanceId));
    let sessionId: string | undefined;
    let previewId: string | undefined;
    function invoke(channel: string, ...args: unknown[]) {
      return daemon.routeInboundInvoke('isolated-cli', channel, args);
    }
    async function execute(input: unknown) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('需要 JSON 对象');
      const { op, ...body } = input as Record<string, unknown>;
      function only(...keys: string[]) {
        if (Object.keys(body).some(key => !keys.includes(key))) throw new Error('不支持的命令参数');
      }
      function idOr(fallback?: string) {
        const id = body.id === undefined ? fallback : body.id;
        if (typeof id !== 'string' || !id) throw new Error('需要任务编号');
        return id;
      }
      switch (op) {
        case 'create': {
          only('id', 'title');
          const result = await invoke(MAKER_INVOKE.CREATE_SESSION, {
            ...body, workspaceKind: 'dialogue', agentKind: 'claude-code', model: 'claude-sonnet-4-6',
          });
          if (!result || typeof result !== 'object' || !('sessionId' in result) || typeof result.sessionId !== 'string') {
            throw new Error('创建任务未返回编号');
          }
          sessionId = result.sessionId;
          return result;
        }
        case 'enqueue': {
          only('id', 'text', 'clientId');
          const clientId = body.clientId === undefined ? randomUUID() : body.clientId;
          return invoke(MAKER_INVOKE.INPUT_ENQUEUE, idOr(sessionId), { clientId, text: body.text });
        }
        case 'queue':
          only('id');
          return invoke(MAKER_INVOKE.INPUT_GET_PROJECTION, idOr(sessionId));
        case 'edit':
          only('id', 'clientId', 'text');
          return invoke(MAKER_INVOKE.INPUT_UPDATE_TEXT, idOr(sessionId), body.clientId, body.text);
        case 'remove':
          only('id', 'clientId');
          return invoke(MAKER_INVOKE.INPUT_REMOVE, idOr(sessionId), body.clientId);
        case 'list':
          return invoke('local-db:sessions:list', body);
        case 'search':
          return invoke('local-db:conversations:search', body);
        case 'get':
          only('id');
          return invoke('local-db:sessions:get', idOr(sessionId));
        case 'rename':
          only('id', 'title');
          return invoke('local-db:sessions:patch-meta', idOr(sessionId), { title: body.title });
        case 'archive':
        case 'restore':
          only('id');
          return invoke('local-db:sessions:patch-meta', idOr(sessionId), { status: op === 'archive' ? 'archived' : 'active' });
        case 'tags':
          only('request');
          return invoke('local-db:task-tags:execute', body.request);
        // 复用已鉴权的本机控制接口，预览不属于远程设备通道。
        case 'preview': {
          only('id');
          const id = idOr(randomUUID());
          const result = await box.request('start', id);
          previewId = id;
          return { id, ...result };
        }
        case 'jobs':
          only();
          return box.request('list');
        case 'cancel':
        case 'collect':
          only('id');
          return box.request(op, idOr(previewId));
        case 'restart':
          only();
          hostPid = verifiedPid(await box.restart(instanceId));
          return { type: 'restarted' };
        default:
          throw new Error('未知命令，请查看 --help');
      }
    }
    if (process.stdin.isTTY) console.error(usage);
    for await (const line of inputLines) {
      if (!line.trim()) continue;
      try {
        const result = await execute(JSON.parse(line));
        console.log(JSON.stringify({ ok: true, hostPid, result }));
      } catch (error) {
        const message = error instanceof SyntaxError ? 'JSON 格式错误' : error instanceof Error ? error.message : '命令失败';
        console.log(JSON.stringify({ ok: false, hostPid, error: message }));
        process.exitCode = 1;
      }
    }
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    lines.close();
    try { await box.disconnect(); } finally {
      try { await daemon.close(); } finally { await box.dispose(); }
    }
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === 'tasks') await tasks();
  else if (!args.length || (args.length === 1 && args[0] === '--help')) console.log(usage);
  else throw new Error('只接受 tasks 或 --help，不能指定资料路径或端口');
} catch (error) {
  console.error(error instanceof Error ? error.message : '隔离任务启动失败');
  process.exitCode = 1;
}
