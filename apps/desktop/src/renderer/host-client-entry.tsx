// 复用独立窗口的主题和组件，避免引入主应用的登录、语音及本地存储初始化。
import { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CirclePause, LockKeyhole, MessageSquare, Plus, RefreshCw, Unplug } from 'lucide-react';
import type { HostClientListItem, HostClientQueue, HostClientWindowApi } from '../shared/hostClientWindow';
import { OlumeMark } from './components/icons/OlumeMark';
import { Button } from './components/ui/button';
import { Textarea } from './components/ui/input';
import './themes/colors';
import { themeService } from './themes/theme-service';
import { cindyDark } from './themes/builtin/cindy-dark';
import { cindyLight } from './themes/builtin/cindy-light';
import './styles/globals.css';
import './host-client.css';

interface Snapshot extends HostClientQueue {
  sessions: HostClientListItem[];
  selected?: HostClientListItem;
  summary: Awaited<ReturnType<HostClientWindowApi['summary']>>;
  editable: boolean;
}

async function load(client: HostClientWindowApi, editable: boolean, id?: string): Promise<Snapshot> {
  const [sessions, summary] = await Promise.all([client.list(), client.summary()]);
  const selected = sessions.find(item => item.id === id) ?? sessions[0];
  const pendingQueue = selected ? (await client.queue(selected.id)).pendingQueue : [];
  return { sessions, selected, pendingQueue, summary, editable };
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const title = (session: HostClientListItem) => session.title?.trim() || '未命名会话';

function summaryLabel({ mode, count }: Snapshot['summary']) {
  if (mode === 'resumed') return `启动时已恢复 ${count} 项`;
  if (mode === 'waiting-network') return `${count} 项等待网络连接`;
  return mode === 'disabled' ? '本窗口不自动恢复' : '没有待恢复任务';
}

export function HostClient({ client }: { client: HostClientWindowApi }) {
  const [snapshot, setSnapshot] = useState<Snapshot | 'offline' | null>(null);
  const [revision, setRevision] = useState(0);
  const disconnected = useRef(false);
  const update = useCallback((next: Snapshot) => {
    if (!disconnected.current) setSnapshot(next);
  }, []);
  const presented = useRef(false);

  useEffect(() => {
    let active = true;
    const offline = () => {
      disconnected.current = true;
      if (active) setSnapshot('offline');
    };
    const unsubscribe = client.onDisconnect(offline);
    // 先订阅，再握手和读取首屏，避免两次读取之间的提交丢失。
    const unsubscribeQueue = client.onQueueChanged(() => {
      if (active && !disconnected.current) setRevision(n => n + 1);
    });
    async function connect() {
      const { mode, allowQueueEdits } = await client.connect();
      if (!active || disconnected.current) return;
      themeService.applyTheme(mode === 'dark' ? cindyDark : cindyLight);
      const result = await load(client, allowQueueEdits);
      if (active && !disconnected.current) setSnapshot(result);
    }
    void connect().catch(offline);
    return () => { active = false; unsubscribeQueue(); unsubscribe(); };
  }, [client]);

  useEffect(() => {
    if (snapshot !== null && !presented.current) {
      presented.current = true;
      client.presented(snapshot !== 'offline');
    }
  }, [client, snapshot]);

  if (!snapshot || snapshot === 'offline') {
    return <main className="host-client host-placeholder" role="status">
      {snapshot ? <Unplug size={28} aria-hidden /> : <OlumeMark size={32} />}
      <h1>{snapshot ? '与独立 Host 的连接已断开' : '正在接入独立 Host…'}</h1>
      {snapshot && <p>会话和队列已隐藏。请关闭此窗口后重新接入。</p>}
    </main>;
  }

  return <Workspace client={client} snapshot={snapshot} revision={revision} update={update} />;
}

function Workspace({ client, snapshot, revision, update }: {
  client: HostClientWindowApi;
  snapshot: Snapshot;
  revision: number;
  update: (next: Snapshot) => void;
}) {
  const { selected, sessions, pendingQueue, editable, summary } = snapshot;
  // 只在当前窗口内按会话保存草稿，断开即随 Workspace 卸载。
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draft = selected ? drafts[selected.id] ?? '' : '';
  function setDraft(text: string) {
    if (selected) setDrafts(previous => ({ ...previous, [selected.id]: text }));
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  // 自动刷新只重读投影。操作期间合并到最新通知，保留选中项和草稿；
  // 未确认的写入仍需用户核对，不能让迟到的读取覆盖它或触发重放。
  const applied = useRef(0);
  useEffect(() => {
    if (busy || error || revision === applied.current) return;
    let stale = false;
    void load(client, editable, selected?.id).then(next => {
      if (stale) return;
      applied.current = revision;
      update(next);
    }).catch(() => { if (!stale) setError(true); });
    return () => { stale = true; };
  }, [busy, error, revision, client, editable, selected?.id, update]);

  // 一次只提交一次动作。更新请求失败时保留草稿，不能自动重放写入。
  async function run(action: () => Promise<Snapshot>, resetDraft = false) {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = await action();
      update(next);
      if (resetDraft) setDraft('');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return <main className="host-client host-workspace" aria-busy={busy}>
    <aside>
      <div className="host-brand"><OlumeMark size={24} />OLUME</div>
      <h2>会话 · {sessions.length}</h2>
      <nav aria-label="独立会话">
        {sessions.map(session => (
          <button key={session.id} type="button" aria-current={selected?.id === session.id}
            disabled={busy || error} onClick={() => {
              if (selected?.id !== session.id) void run(async () => ({
                ...snapshot, selected: session, ...await client.queue(session.id),
              }));
            }}>
            <strong title={title(session)}>{title(session)}</strong>
            <time dateTime={session.updatedAt}>{dateFormat.format(new Date(session.updatedAt))}</time>
          </button>
        ))}
      </nav>
      <footer>独立 Host · 合成数据<br />{summaryLabel(summary)}</footer>
    </aside>
    <section aria-label="暂停队列">
      <header>
        <div className="min-w-0">
          <h1 title={selected && title(selected)}>{selected ? title(selected) : '独立 Host'}</h1>
          <p>{selected ? `暂停队列 · ${pendingQueue.length} 条` : '独立会话'}
            {!editable && <span><LockKeyhole size={13} aria-hidden />只读</span>}
          </p>
        </div>
        <Button compact variant="secondary" disabled={busy}
          onClick={() => void run(() => load(client, editable, selected?.id))}>
          <RefreshCw size={14} aria-hidden />刷新
        </Button>
      </header>
      {error && <p role="alert">操作未能确认。请先刷新，核对队列后再操作。</p>}
      {pendingQueue.length && selected ? (
        <ol aria-label="待处理文本" key={selected.id}>
          {pendingQueue.map(({ clientId, text, held }, index) => (
            <li key={clientId}>
              <span aria-hidden>{index + 1}</span>
              <div>{held && <strong>暂缓</strong>}<p>{text}</p></div>
              {editable && <Button compact tone="danger" variant="secondary" size="sm" disabled={busy || error}
                aria-label={`移除第 ${index + 1} 条`} onClick={() => void run(async () => ({
                  ...snapshot, ...await client.remove(selected.id, clientId),
                }))}>移除</Button>}
            </li>
          ))}
        </ol>
      ) : (
        <div className="host-placeholder" role="status">
          {selected ? <CirclePause size={30} aria-hidden /> : <MessageSquare size={30} aria-hidden />}
          <h2>{selected ? '暂停队列为空' : '暂无独立会话'}</h2>
          <p>{selected ? '加入队列的文本不会自动发送。' : '在独立 Host 中创建会话后，点击刷新。'}</p>
        </div>
      )}
      {editable && selected && <form onSubmit={event => {
        event.preventDefault();
        if (!error && draft.trim()) void run(async () => ({ ...snapshot, ...await client.enqueue(selected.id, draft) }), true);
      }}>
        <Textarea aria-label="待加入的文本" placeholder="添加待处理文本" rows={2}
          className="resize-none" value={draft} onChange={setDraft} disabled={busy} />
        <div><span>仅保存到暂停队列，不会发送。</span>
          <Button type="submit" compact disabled={busy || error || !draft.trim()}><Plus size={15} aria-hidden />加入队列</Button>
        </div>
      </form>}
    </section>
  </main>;
}

export function mountHostClient(client: HostClientWindowApi) {
  const initialMode = client.attachedMode ?? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  themeService.applyTheme(initialMode === 'dark' ? cindyDark : cindyLight);
  createRoot(document.getElementById('root')!).render(<HostClient client={client} />);
}
