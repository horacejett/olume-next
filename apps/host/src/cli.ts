// OLUME 本机隔离入口。local 走 v0.1.198 Host API，tasks 保留 daemon 桥。业务库只由独立 Host 打开。
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { taskDirectory } from './test-support/control-scope.js';
import type { HostMcpListResult } from './ipc-bindings/maker-mcp.js';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { readAttachedWindowThemeSnapshot } from '../../desktop/src/main/windowThemeSnapshotCore.js';
import { attachDesktopHost } from '../../desktop/src/main/host-delegation.js';
import { createDesktopLauncher } from './desktop-launch.js';
import { createDetachedSandbox } from './test-support/detached.js';

const usage = `OLUME 隔离任务
用法  pnpm --silent --filter @olume/host-storage-probe run cli local
保留守护进程桥接路径时将 local 换成 tasks。
每行输入一条 JSON 命令。仅使用临时合成资料，退出后清空。不会调用模型。
  {"op":"profile"}
  {"op":"settings","section":"appearance"}
  {"op":"settings-set","section":"appearance","value":{"uiSize":18,"motion":0}}
  {"op":"settings-reset","section":"appearance","fields":["uiFont"]}
  {"op":"settings-set","section":"autoResume","value":false}
  {"op":"settings-set","section":"sidebar","value":{"op":"pinnedOrder","mutation":{"kind":"promote","entryId":"task-1"}}}
  {"op":"settings-set","section":"shortcuts","value":{"op":"set","id":"toggle-sidebar","combo":null}}
  {"op":"settings-set","section":"shortcuts","value":{"op":"clear","id":"toggle-sidebar"}}
  {"op":"create","title":"整理测试记录"}
  {"op":"enqueue","text":"核对合成记录"}
  {"op":"queue"}
  {"op":"move","clientId":"输入编号","targetIndex":0}
  {"op":"merge","clientIds":["相邻编号一","相邻编号二"]}
  {"op":"startup-summary"}
  {"op":"window-theme","systemIsDark":false}
  {"op":"mcp-list"}
  {"op":"mcp-list","context":{"agentKind":"codex"}}
  {"op":"desktop-open","allowQueueEdits":false}
  {"op":"desktop-close"}
  {"op":"interrupted-pending"}
  {"op":"interrupted-candidates"}
  {"op":"hold","clientId":"输入编号"}
  {"op":"release","clientId":"输入编号"}
  {"op":"release-all"}
  {"op":"edit","clientId":"输入编号","text":"核对修订记录"}
  {"op":"remove","clientId":"输入编号"}
  {"op":"list"}
  {"op":"get-many","ids":["任务 UUID"]}
  {"op":"search","query":"记录"}
  {"op":"rename","id":"任务 UUID","title":"新标题"}
  {"op":"tags","request":{"action":"list"}}
  {"op":"preview"}
  {"op":"restart"}
  {"op":"collect"}
仅 local 在 macOS 可显式打开已构建的隔离桌面。默认只读，allowQueueEdits 为 true 时仅由窗口编辑暂停队列。
还支持 get、archive、restore、jobs、cancel。id 缺省时使用本次最近创建的任务或预览编号。
设置分为 appearance、layout、sidebar、shortcuts 和 autoResume。settings-pause 暂停 Host 写设置，重启后保持，settings-resume 重新读取后接管。
重启时保留设置和队列。autoResume 默认开启，关闭后用 preview 和原编号手动恢复未完成的预览。
队列始终暂停。enqueue 自动生成 clientId，也可以指定编号。重复提交同一条待处理输入会保留原文。
hold 标记单条暂缓，release 只解除指定输入，release-all 解除全部标记。三者均不派发消息。
list、search 可指定 status 为 active 或 archived，支持 limit。Ctrl+D 退出。`;

async function tasks(local: boolean) {
  if (process.platform === 'win32') throw new Error('Windows 尚未支持隔离 Host 交接');
  const bridge = local ? undefined : await import('../../remote-daemon/src/edge/daemonServer.js');
  const box = createDetachedSandbox();
  const daemon = bridge && new bridge.RemoteDaemonServer({ rootDir: taskDirectory(dirname(box.control)) });
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const inputLines = lines[Symbol.asyncIterator]();
  const lifetime = new AbortController();
  const launcher = local ? createDesktopLauncher(box, lifetime.signal) : undefined;
  const stop = () => { lifetime.abort(); lines.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  lines.once('SIGINT', stop);
  try {
    const instanceId = (await daemon?.start())?.instanceId;
    function verifiedPid(host: { pid: number }) {
      if ((daemon && daemon.upstreamPid !== host.pid) || host.pid === process.pid) throw new Error('独立 Host 身份不匹配');
      return host.pid;
    }
    // 独立本机路径与桌面共享启动握手，不在核验账号和实例前提前声明恢复。
    async function connect(restart = false) {
      const host = restart ? await box.restart(instanceId, !local) : await box.attach(instanceId, !local);
      const hostPid = verifiedPid(host);
      const api = await box.openSession();
      const desktop = local ? await attachDesktopHost(api,
        { allowQueueEdits: true, allowStartupResume: true, allowSettingsEdits: true, allowMcpSettings: true },
        () => lifetime.signal.throwIfAborted(), lifetime.signal) : undefined;
      return { hostPid, api, desktop };
    }
    let { hostPid, api, desktop } = await connect();
    let sessionId: string | undefined;
    let previewId: string | undefined;
    // 新建、改名和标签仍是隔离入口自己的动作，不向窗口授权。
    function invoke(channel: string, ...args: unknown[]) {
      if (daemon) return daemon.routeInboundInvoke('isolated-cli', channel, args);
      const [id, item] = args;
      switch (channel) {
        case MAKER_INVOKE.CREATE_SESSION: return api.request('/api/sessions/create', id);
        case 'local-db:sessions:patch-meta': return api.request('/api/sessions/update', { sessionId: id, patch: item });
        case 'local-db:task-tags:execute': return api.request('/api/task-tags/execute', { request: id });
        default:
          if (!desktop) throw new Error('不支持的本机任务操作');
          return desktop.invoke(channel, ...args);
      }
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
      if (typeof op === 'string' && ['enqueue', 'hold', 'release', 'release-all', 'move', 'merge', 'edit', 'remove'].includes(op)) {
        launcher?.assertCliQueueWritable();
      }
      switch (op) {
        case 'desktop-open':
          only('allowQueueEdits');
          if (!launcher) throw new Error('隔离桌面仅供本机入口使用');
          if (body.allowQueueEdits !== undefined && typeof body.allowQueueEdits !== 'boolean') {
            throw new Error('allowQueueEdits 必须是布尔值');
          }
          return launcher.open(body.allowQueueEdits, desktop?.startupResumeConfirmation);
        case 'desktop-close':
          only();
          if (!launcher) throw new Error('隔离桌面仅供本机入口使用');
          return launcher.close();
        case 'window-theme':
          only('systemIsDark');
          if (!desktop || typeof body.systemIsDark !== 'boolean') throw new Error('需要本机接入和系统主题');
          return readAttachedWindowThemeSnapshot(desktop.clientData, body.systemIsDark);
        case 'mcp-list': {
          only('context');
          if (!desktop) throw new Error('仅允许本机读取外部工具目录');
          const result = await desktop.invoke(MAKER_INVOKE.MCP_CUSTOM_LIST, body.context) as HostMcpListResult;
          // 预览和原列表均只显示目录字段，地址、额外请求头不进入终端。
          const servers = result.servers.map(({ id, name, transport, available }) => ({
            id, name, transport, ...(available !== undefined ? { available } : {}),
          }));
          return body.context === undefined ? servers : { agentKind: result.agentKind, engineKind: result.engineKind, servers };
        }
        case 'profile':
          only();
          return api.request('/api/profile', {});
        case 'settings':
          // 单独读取一个域时，其他设置文件损坏不应影响此处。
          only('section');
          return box.local('settings', { action: 'get', ...body });
        case 'settings-set':
          only('section', 'value');
          if (desktop && body.section === 'appearance') return desktop.invoke('appearance-settings:set-patch', body.value);
          if (desktop && body.section === 'layout') return desktop.invoke('layout:set', body.value);
          if (body.section === 'appearance') return api.request('/api/settings/appearance/set', { patch: body.value });
          if (body.section === 'layout') return api.request('/api/settings/layout/set', { layout: body.value });
          if (body.section === 'shortcuts') return api.request('/api/settings/shortcuts/set', { overrides: body.value });
          if (body.section === 'sidebar') {
            if (!body.value || typeof body.value !== 'object' || Array.isArray(body.value)) throw new Error('请提供一项侧边栏操作');
            return api.request('/api/settings/sidebar/set', { value: { dataOwnerId: api.owner.dataOwnerId, ...body.value } });
          }
          return box.local('settings', { action: 'set', ...body });
        case 'settings-reset':
          only('section', 'fields');
          if (body.fields === undefined && (body.section === 'appearance' || body.section === 'layout')) {
            if (desktop) return desktop.invoke(body.section === 'layout' ? 'layout:reset' : 'appearance-settings:reset');
            return api.request('/api/settings/' + body.section + '/reset', {});
          }
          return box.local('settings', { action: 'reset', ...body });
        case 'settings-pause':
        case 'settings-resume':
          only();
          return box.local('settings', { action: op === 'settings-pause' ? 'pause' : 'resume' });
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
        case 'hold':
        case 'release':
        case 'release-all': {
          if (op === 'release-all') only('id');
          else {
            only('id', 'clientId');
            if (typeof body.clientId !== 'string' || !body.clientId.trim()) throw new Error('需要输入编号');
          }
          const id = idOr(sessionId);
          const clientId = op === 'hold' ? body.clientId : null;
          const options = op === 'release' ? { releaseClientId: body.clientId } : {};
          return desktop ? desktop.invoke('maker:input:set-hold', id, clientId, options)
            : api.request('/api/input/set-hold', { sessionId: id, clientId, options });
        }
        case 'move':
        case 'merge': {
          const move = op === 'move';
          if (move) only('id', 'clientId', 'targetIndex', 'opts');
          else only('id', 'clientIds', 'opts');
          const args = move ? [idOr(sessionId), body.clientId, body.targetIndex] : [idOr(sessionId), body.clientIds];
          const channel = move ? MAKER_INVOKE.INPUT_MOVE : 'maker:input:merge';
          if (desktop) return desktop.invoke(channel, ...args, body.opts, desktop.owner);
          if (body.opts !== undefined) args.push(body.opts);
          return api.invoke(channel, args);
        }
        case 'startup-summary':
          only();
          if (desktop) return desktop.invoke('local-db:sessions:startup-auto-resume-summary');
          return api.invoke('local-db:sessions:startup-auto-resume-summary', []);
        case 'interrupted-pending':
        case 'interrupted-candidates':
          only();
          if (desktop) return desktop.invoke(op === 'interrupted-pending'
            ? 'local-db:sessions:interrupted-pending' : 'local-db:sessions:interrupted-resume-candidates');
          return api.request('/api/sessions/' + op, {});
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
          only('limit', 'status');
          if (desktop) return desktop.invoke('local-db:sessions:list', body.limit, body.status);
          return invoke('local-db:sessions:list', body);
        case 'get-many':
          only('ids');
          if (!desktop) throw new Error('批量查询仅供本机入口使用');
          return desktop.invoke('local-db:sessions:get-many', body.ids);
        case 'search':
          return invoke('local-db:conversations:search', body);
        case 'get':
          only('id');
          if (desktop) return desktop.invoke('local-db:sessions:get', idOr(sessionId), desktop.owner);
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
          launcher?.offline();
          ({ hostPid, api, desktop } = await connect(true));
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
    lifetime.abort();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    lines.close();
    await launcher?.close();
    try { await box.disconnect(); } finally {
      try { await daemon?.close(); } finally { await box.dispose(); }
    }
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && (args[0] === 'local' || args[0] === 'tasks')) await tasks(args[0] === 'local');
  else if (!args.length || (args.length === 1 && args[0] === '--help')) console.log(usage);
  else throw new Error('只接受 local、tasks 或 --help，不能指定资料路径或端口');
} catch (error) {
  console.error(error instanceof Error ? error.message : '隔离任务启动失败');
  process.exitCode = 1;
}
