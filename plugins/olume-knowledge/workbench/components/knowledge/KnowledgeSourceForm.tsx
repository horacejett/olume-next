import { knowledge } from '@/knowledge'
import { authMode } from '../../sources'
import { IMA_ORIGIN } from '../../../connection-state.js'
import * as React from 'react'
import { AlertCircle, CheckCircle2, Loader2, XCircle } from '@/lib/icons'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { KNOWLEDGE_SOURCE_TYPE_OPTIONS } from '@/lib/knowledge-source-labels'
import { suggestLocalNetwork } from '../../../legacy-sources.js'
import type {
  KnowledgeSource,
  KnowledgeSourceInput,
  KnowledgeSourceType,
  KnowledgeTestResult,
} from '@olume/shared'

const addresses: Partial<Record<KnowledgeSourceType, string>> = {
  bisheng: '例如：http://rag.internal:3001',
  gbrain: '例如：https://gbrain.internal:3131',
  weknora: 'https://weknora.example.com/mcp/端点编号',
  dify: 'https://api.dify.ai/v1',
  ragflow: 'https://ragflow.example.com/api/v1/mcp',
  llmwiki: '例如：/Users/你的用户名/Documents/项目名',
}

const hints: Partial<Record<KnowledgeSourceType, string>> = {
  weknora: '在 WeKnora 的「发布集成」中创建 MCP 端点，授权列出知识库、列出文档、检索和阅读。新增、修改和删除请分别授权 add_document、update_document 和 delete_document。访问 Wiki 需授权索引、搜索和阅读。',
  ima: '在 ima 授权页获取同一组客户端 ID 和 API 密钥。凭据仅发送至 ima.qq.com。文件通过腾讯云存储传输。个人笔记可新建、追加或加入知识库，覆盖和删除需在 ima 中操作。',
  dify: '使用知识库的 API 密钥。私有部署请填写自己的服务地址，可包含 /v1。',
  ragflow: '可填部署地址或官方 MCP 端点（以 /api/v1/mcp 结尾）。读取和上传需同一服务的数据集访问权限，上传后会提交解析。',
  llmwiki: '填写本机项目目录或 .wiki 目录。新项目保存后可在「整库管理」中初始化。检索使用 index.md，来源维护另行确认。路径加密保存。',
}

export interface KnowledgeSourceFormProps {
  /** 编辑模式传入已有知识源，新建模式传 null */
  source: KnowledgeSource | null
  onSaved: () => void
  onCancel: () => void
}

export function KnowledgeSourceForm({
  source,
  onSaved,
  onCancel,
}: KnowledgeSourceFormProps): React.ReactElement {
  const isEdit = source !== null

  // 表单状态（凭据不回填：编辑模式留空表示「不修改」）
  const [name, setName] = React.useState(source?.name ?? '')
  const [type, setType] = React.useState<KnowledgeSourceType>(source?.type ?? 'bisheng')
  const [baseUrl, setBaseUrl] = React.useState(source?.baseUrl ?? '')
  const [username, setUsername] = React.useState(source?.username ?? '')
  const [uploadKey, setUploadKey] = React.useState('')
  const [credential, setCredential] = React.useState('')
  const [enabled, setEnabled] = React.useState(source?.pendingCredential
    ? source.state === 'draft' && !source.startDisabled
    : source?.enabled ?? true)

  const [local, setLocal] = React.useState(source?.local ?? false)
  const wiki = type === 'llmwiki'
  const ima = type === 'ima'
  const needsAccount = type === 'bisheng' || ima
  const legacy = isEdit && !wiki && !source.pendingCredential && !source.baseUrl
  const keepSaved = isEdit && !source.pendingCredential
  const keyLabel = type === 'gbrain' || type === 'weknora' ? '访问令牌' : 'API 密钥'
  const endpoint = URL.canParse(baseUrl) ? new URL(baseUrl) : undefined

  function changeAddress(value: string): void {
    setBaseUrl(value)
    const next = URL.canParse(value) ? new URL(value) : undefined
    if (endpoint?.origin === next?.origin) return
    if (endpoint) {
      setCredential('')
      setUploadKey('')
    }
    if (next && !wiki && !ima) setLocal(suggestLocalNetwork(type, next))
  }

  // UI 状态
  const [saving, setSaving] = React.useState(false)
  const [testing, setTesting] = React.useState(false)
  const [testResult, setTestResult] = React.useState<KnowledgeTestResult | null>(
    source?.lastTestResult ?? null,
  )
  /** 由当前表单值构建 IPC 载荷 */
  const buildInput = React.useCallback((): KnowledgeSourceInput => ({
    name: name.trim(),
    type,
    baseUrl: baseUrl.trim(),
    authMode: authMode(type),
    username: needsAccount ? username.trim() || undefined : undefined,
    local, credential, uploadKey: type === 'weknora' ? uploadKey.trim() : undefined,
    enabled,
  }), [name, type, baseUrl, username, credential, uploadKey, enabled, local, needsAccount])

  // 保留早期连接中未记录在公开配置里的地址和用户名。
  const unchanged = source && !credential && !uploadKey && !source.pendingCredential &&
    baseUrl.trim() === source.baseUrl && username.trim() === (source.username ?? '') && local === source.local
  const valid = Boolean(name.trim() && (unchanged ||
    (baseUrl.trim() && (wiki || (credential.trim() && (!needsAccount || username.trim()))))))
  const canProbe = unchanged && enabled && source.enabled && source.name === name.trim()

  async function handleSubmit(test: boolean): Promise<void> {
    if (saving || testing || !valid) return
    setTesting(test)
    setSaving(true)
    let saved = false
    try {
      if (test && canProbe && source) {
        setTestResult(await knowledge.testSource(source.id))
        return
      }
      const id = source ? await knowledge.updateSource(source, buildInput()) : await knowledge.createSource(buildInput())
      saved = true
      setCredential('')
      setUploadKey('')
      if (test) {
        const result = await knowledge.testSource(id)
        if (result.success) toast.success('已保存，连接正常')
        else toast.error('已保存，连接测试失败', { description: result.message })
      } else toast.success(source ? '知识源已保存' : '知识源已创建')
    } catch (error) {
      toast.error(saved ? '已保存，测试失败' : '操作失败', { description: (error as Error).message })
    } finally {
      setSaving(false)
      setTesting(false)
      if (saved) onSaved()
    }
  }

  return (
    <form onSubmit={event => { event.preventDefault(); void handleSubmit(false) }} className="flex flex-col gap-4">
      {legacy && <p className="text-xs text-muted-foreground">已保留旧版连接。修改地址或账号时，请重新填写完整凭据。</p>}
      {source?.pendingCredential && <p className="text-xs text-muted-foreground">填写凭据后保存连接。</p>}
      {/* 名称 + 类型 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ks-name">名称</Label>
          <Input
            id="ks-name" maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：物资采购知识库"
            required={!legacy}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ks-type">类型</Label>
          <Select
            value={type}
            onValueChange={(v) => {
              setType(v as KnowledgeSourceType)
              setCredential('')
              setUploadKey('')
              setUsername('')
              setLocal(false)
              setBaseUrl(v === 'ima' ? IMA_ORIGIN + '/' : '')
              setTestResult(null)
            }}
            disabled={isEdit}
          >
            <SelectTrigger id="ks-type">
              <SelectValue placeholder="选择知识库类型" />
            </SelectTrigger>
            <SelectContent>
              {KNOWLEDGE_SOURCE_TYPE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {isEdit && (
            <div className="text-[11px] text-muted-foreground">已有知识源的类型不可修改</div>
          )}
        </div>
      </div>

      {hints[type] && (
        <div className="text-sm leading-relaxed text-muted-foreground" id="ks-hint">
          {hints[type]}
          {ima && <a className="ml-1 inline-block text-foreground underline underline-offset-4" href="https://ima.qq.com/agent-interface">打开 ima 授权页</a>}
        </div>
      )}
      {!ima && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ks-baseurl">{wiki ? '本地 Wiki 目录' : type === 'weknora' ? 'MCP 端点地址' : '服务地址'}</Label>
          <Input
            id="ks-baseurl" maxLength={1024}
            value={baseUrl}
            autoComplete="off"
            aria-describedby={hints[type] ? 'ks-hint' : undefined}
            onChange={(e) => changeAddress(e.target.value)}
            placeholder={wiki && keepSaved ? '留空沿用已授权目录' : addresses[type]}
            required={!legacy && !(wiki && keepSaved)}
          />
        </div>
      )}

      {!wiki && (
        <div className={cn('grid grid-cols-1 gap-3', needsAccount && 'sm:grid-cols-2')}>
          {needsAccount && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="ks-username">{ima ? '客户端 ID' : '用户名'}</Label>
              <Input
                id="ks-username" maxLength={200} autoComplete="off"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder={ima ? (keepSaved ? '留空沿用原凭据' : '填写 Client ID') : '服务账号用户名'}
                required={!legacy && !(ima && keepSaved)}
              />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="ks-credential">{type === 'bisheng' ? '密码' : keyLabel}</Label>
            <Input
              id="ks-credential" maxLength={2048} autoComplete="new-password" type="password"
              value={credential}
              onChange={(e) => setCredential(e.target.value)}
              placeholder={keepSaved ? '留空表示不修改' : type === 'bisheng' ? '服务账号密码' : '填写' + keyLabel}
            />
          </div>
        </div>
      )}

      {type === 'weknora' && (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ks-upload-key">服务 API 密钥（可选）</Label>
          <Input id="ks-upload-key" type="password" autoComplete="new-password" value={uploadKey}
            onChange={event => setUploadKey(event.target.value)} maxLength={2048}
            placeholder={source?.hasUploadKey ? '已保存密钥' : '填写同一服务的 API 密钥'} />
          <p className="text-xs leading-relaxed text-muted-foreground">
            上传、分块和维基维护需读写权限。创建或删除知识库需 manage_kbs，清空需完整权限。仅配置 MCP 时可使用已授权的工具。
            {keepSaved && '更换密钥时请同时填写访问令牌。只更换令牌会清除原件上传密钥。'}
          </p>
        </div>
      )}
      {!wiki && !ima && (
        <div className="flex flex-col gap-1.5">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={local} onChange={event => setLocal(event.target.checked)} />
            此服务位于本机或局域网
          </label>
          {!local && type === 'bisheng' && endpoint?.protocol === 'http:' && (
            <p role="status" className="text-xs leading-relaxed text-muted-foreground">
              公网 HTTP 无法验证公钥来源，会话令牌和文档内容可能被截取。取不到有效公钥或加密失败时将停止登录，绝不发送明文密码。
            </p>
          )}
        </div>
      )}
      {/* 启用开关 */}
      <div className="flex items-center justify-between rounded-md border border-border/50 px-3 py-2.5">
        <div>
          <div className="text-sm font-medium text-foreground">启用此知识源</div>
          <div className="mt-0.5 text-xs text-muted-foreground">关闭后不参与浏览、搜索、引用或任务自主检索</div>
        </div>
        <Switch aria-label="启用此知识源" checked={enabled} onCheckedChange={setEnabled} />
      </div>

      {/* 测试连接 */}
      <div className="flex flex-col gap-3 rounded-md border border-border/50 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-36 flex-1">
            <div className="text-sm font-medium text-foreground">连接测试</div>
            <div className="mt-0.5 text-xs text-muted-foreground">
              {canProbe ? '使用当前连接测试' : enabled ? '先保存配置，再测试连接。测试失败也会保留配置。' : '启用后可测试。'}
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleSubmit(true)}
            disabled={!enabled || !valid || saving}
          >
            {testing && <Loader2 size={14} className="animate-spin" />}
            <span>{testing ? '测试中…' : canProbe ? '测试连接' : '保存并测试'}</span>
          </Button>
        </div>

        {canProbe && testResult && (
          <div
            className={cn(
              'flex items-start gap-2 rounded-md px-3 py-2 text-sm',
              testResult.success
                ? 'bg-success/10 text-success'
                : 'bg-destructive/10 text-destructive',
            )}
          >
            {testResult.success ? (
              <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
            ) : (
              <XCircle size={16} className="mt-0.5 shrink-0" />
            )}
            <div className="flex-1">
              <div className="font-medium">{testResult.success ? '连接成功' : '连接失败'}</div>
              <div className="mt-0.5 text-xs opacity-90">{testResult.message}</div>
            </div>
          </div>
        )}
        {isEdit && !testResult && !testing && (
          <div className="flex items-start gap-2 rounded-md bg-warning/10 px-3 py-2 text-sm text-warning">
            <AlertCircle size={16} className="mt-0.5 shrink-0" />
            <div className="text-xs">尚未测试连接。配置变更后建议重新测试。</div>
          </div>
        )}
      </div>

      {/* 底部按钮 */}
      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
          {isEdit ? '返回' : '取消'}
        </Button>
        <Button type="submit" disabled={saving || !valid}>
          {saving && !testing && <Loader2 size={14} className="animate-spin" />}
          <span>{isEdit ? '保存修改' : '创建知识源'}</span>
        </Button>
      </div>
    </form>
  )
}
