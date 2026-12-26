/**
 * McpServersSection —— 设置 → 工具 页里的「外部」分组(用户自定义的远程 MCP)。
 *
 * 与「内置」分组(BuiltinToolsSection)同页:内置在上、外部在下,组成「工具」页。
 * 一张卡片,每行一个用户自定义的远程 MCP(name + transport + url),行尾编辑/删除;
 * 底部「添加」入口打开 McpServerDialog。配置全局跟随账号存 localDb,「配了就生效」——
 * 存在即注入两个 agent(Claude / Codex),删除即停用(下次新建会话生效)。
 *
 * 数据经 maker.listCustomMcpServers() 拉取;CRUD 后 main 广播 MCP_CHANGED → 本页 refetch。
 * 颜色全走主题 token。
 */

import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';

import { toast } from '@/lib/toast';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
  type DataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { createOwnerScopedLruCache } from '@/lib/ownerScopedCache';
import { deleteCustomMcpServer, listCustomMcpServers } from '@/lib/customMcpServers';
import { Button } from '@/components/ui/button';
import { ErrorNotice } from '@/components/ui/error-notice';
import { SettingsCard, SettingsSection } from '@/components/ui/settings-rows';
import { McpServerDialog } from './McpServerDialog';

import type { CustomMcpConfig, CustomMcpInitializeIssue, CustomMcpListEntry } from '@/../shared/customMcp';

type DialogState = { mode: 'create' } | { mode: 'edit'; config: CustomMcpConfig } | null;

function RowIconButton({
  icon,
  label,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-soft)]"
    >
      {icon}
    </button>
  );
}

function Divider() {
  return <div className="border-t" style={{ borderColor: 'var(--settings-theme-card-border)' }} />;
}

// 只呈现协议约定的提示，不把任意错误字段、消息或响应正文交给翻译器。
const issueMessages = {
  oauth: 'settings.mcp.initialize.oauth',
  unauthorized: 'settings.mcp.initialize.unauthorized',
  server: 'settings.mcp.initialize.server',
  network: 'settings.mcp.initialize.network',
} as const satisfies Record<CustomMcpInitializeIssue['category'], string>;

function InitializeIssue({ issue }: { issue: CustomMcpInitializeIssue }) {
  const { t } = useTranslation();
  const { category, httpStatus } = issue;
  if (typeof category !== 'string' || !Object.hasOwn(issueMessages, category)) return null;
  const hasStatus = typeof httpStatus === 'number'
    && Number.isInteger(httpStatus)
    && httpStatus >= 100
    && httpStatus <= 599;
  return (
    <span role="status" className="col-start-2 row-start-3 text-pretty text-13 leading-5 text-[var(--error-fg-strong)] [overflow-wrap:anywhere] [@container(max-width:430px)]:col-end-4">
      {hasStatus && `HTTP ${httpStatus} · `}
      {t(issueMessages[category])}
    </span>
  );
}

// 端点仍按路径区分。仅编辑时需要完整地址，不在列表展示凭据、查询串和片段。
function displayEndpoint(value: string): string {
  const url = URL.parse(value);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return '';
  return url.origin + url.pathname;
}

function McpRow({
  config,
  onEdit,
  onDelete,
}: {
  config: CustomMcpListEntry;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-5 py-4">
      <div
        className="row-start-1 row-end-4 flex h-9 w-9 items-center justify-center rounded-lg text-11 font-semibold uppercase"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--settings-btn-secondary-border)',
          color: 'var(--settings-section-desc)',
        }}
      >
        {config.transport}
      </div>
      <span
        className="col-start-2 row-start-1 text-14 font-medium leading-tight [overflow-wrap:anywhere]"
        style={{ color: 'var(--settings-section-title)' }}
      >
        {config.name}
      </span>
      <span
        className="col-start-2 row-start-2 text-13 leading-5 [overflow-wrap:anywhere] [@container(max-width:430px)]:col-end-4"
        style={{ color: 'var(--settings-section-desc)' }}
      >
        {displayEndpoint(config.url)}
      </span>
      {config.initializeIssue && <InitializeIssue issue={config.initializeIssue} />}
      <div className="col-start-3 row-start-1 row-end-4 flex items-center gap-1 [@container(max-width:430px)]:row-end-2">
        <RowIconButton icon={<Pencil size={16} />} label={t('settings.mcp.editAria')} onClick={onEdit} />
        <RowIconButton icon={<Trash2 size={16} />} label={t('settings.mcp.deleteAria')} onClick={onDelete} />
      </div>
    </div>
  );
}

function AddRow({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-[var(--settings-menu-bg-hover)]"
    >
      <div
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
        style={{
          backgroundColor: 'var(--surface)',
          border: '1px solid var(--settings-btn-secondary-border)',
          color: 'var(--settings-section-desc)',
        }}
      >
        <Plus size={18} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-14 font-medium leading-tight" style={{ color: 'var(--settings-section-title)' }}>
          {t('settings.mcp.addCustom.title')}
        </span>
        <span
          className="text-13 leading-5 [overflow-wrap:anywhere]"
          style={{ color: 'var(--settings-section-desc)' }}
        >
          {t('settings.mcp.addCustom.subtitle')}
        </span>
      </div>
      <ChevronRight size={18} style={{ color: 'var(--text-tertiary)' }} />
    </button>
  );
}

// 暂态诊断只跟随本次列表读取，不传给配置编辑器或写入账号缓存。
function serverConfig({ id, name, transport, url, headers }: CustomMcpConfig): CustomMcpConfig {
  return { id, name, transport, url, headers };
}

interface McpListState {
  owner: DataOwnerGeneration;
  servers: CustomMcpListEntry[] | null;
  failed?: boolean;
}

const mcpServersCache = createOwnerScopedLruCache<string, CustomMcpConfig[]>(4);
const MCP_SERVERS_CACHE_KEY = 'local';

export function McpServersSection() {
  const { t } = useTranslation();
  const { confirm } = useConfirmDialog();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const [state, setState] = useState<McpListState>(() => ({
    owner,
    servers: mcpServersCache.get(MCP_SERVERS_CACHE_KEY, owner) ?? null,
  }));
  const [dialog, setDialog] = useState<DialogState>(null);
  const ownerState = state.owner === owner ? state.servers : mcpServersCache.get(MCP_SERVERS_CACHE_KEY, owner);
  const servers = ownerState ?? [];
  const unread = ownerState == null;
  const failed = unread && state.owner === owner && state.failed === true;
  const loading = unread && !failed;

  const request = useRef(0);
  const pendingDelete = useRef<AbortController | null>(null);
  const refetch = useCallback(async () => {
    const sequence = ++request.current;
    const reqOwner = getDataOwnerGeneration();
    try {
      const list = await listCustomMcpServers();
      if (sequence !== request.current || !isDataOwnerGenerationCurrent(reqOwner)) return;
      mcpServersCache.set(MCP_SERVERS_CACHE_KEY, list.map(serverConfig), reqOwner);
      setState({ owner: reqOwner, servers: list });
    } catch {
      if (sequence !== request.current || !isDataOwnerGenerationCurrent(reqOwner)) return;
      // 变更通知可能来自恢复或重新配置，读取失败时不能继续显示旧故障。
      setState({
        owner: reqOwner,
        servers: mcpServersCache.get(MCP_SERVERS_CACHE_KEY, reqOwner) ?? null,
        failed: true,
      });
    }
  }, []);

  useEffect(() => {
    setDialog(null);
    void refetch();
    const off = window.electronAPI.maker.onMcpChanged(() => void refetch());
    return () => {
      request.current++;
      pendingDelete.current?.abort();
      off();
    };
  }, [refetch, owner]);

  const handleDelete = useCallback(
    async (config: CustomMcpConfig) => {
      pendingDelete.current?.abort();
      const controller = new AbortController();
      pendingDelete.current = controller;
      const ok = await confirm({
        presentation: 'standard',
        title: t('settings.mcp.deleteConfirm.title', { name: config.name }),
        description: t('settings.mcp.deleteConfirm.message'),
        confirmText: t('settings.mcp.deleteConfirm.confirm'),
        cancelText: t('settings.mcp.cancel'),
      }, controller.signal);
      if (!ok || controller.signal.aborted || !isDataOwnerGenerationCurrent(owner)) return;
      try {
        await deleteCustomMcpServer(config.id);
        if (isDataOwnerGenerationCurrent(owner)) toast.success(t('settings.mcp.toast.deleted'));
      } catch {
        if (isDataOwnerGenerationCurrent(owner)) toast.error(t('settings.mcp.toast.deleteFailed'));
      }
    },
    [confirm, owner, t],
  );

  return (
    <SettingsSection title={t('settings.mcp.title')} description={t('settings.mcp.subtitle')}>
      {failed && (
        <ErrorNotice
          role="alert"
          message={t('bots.capabilities.mcpLoadFailed')}
          actions={
            <Button
              variant="secondary"
              size="sm"
              data-settings-search-action="Retry loading the MCP server list after a failed read"
              onClick={() => void refetch()}
            >
              {t('bots.retry')}
            </Button>
          }
        />
      )}
      {!loading && (
        <SettingsCard className="flex flex-col [container-type:inline-size]">
          {servers.map((s, i) => (
            <Fragment key={s.id}>
              {i > 0 && <Divider />}
              <McpRow
                config={s}
                onEdit={() => setDialog({ mode: 'edit', config: serverConfig(s) })}
                onDelete={() => void handleDelete(s)}
              />
            </Fragment>
          ))}
          {servers.length > 0 && <Divider />}
          <AddRow onClick={() => setDialog({ mode: 'create' })} />
        </SettingsCard>
      )}

      {state.owner === owner && dialog && (
        <McpServerDialog
          initial={dialog.mode === 'edit' ? dialog.config : undefined}
          existingIds={servers.map((s) => s.id)}
          onClose={() => setDialog(null)}
          onSaved={() => {
            if (!isDataOwnerGenerationCurrent(owner)) return;
            setDialog(null);
            void refetch();
          }}
        />
      )}
    </SettingsSection>
  );
}
