import * as React from 'react'
import { toast } from 'sonner'
import type {
  MeetingDoubaoAuthMode,
  MeetingDoubaoResourceId,
  MeetingDoubaoSettings,
  MeetingDoubaoSettingsUpdate,
} from '../../../../types'
import { MEETING_DOUBAO_RESOURCES } from '../../../../types'
import { ExternalLink, Loader2, TestTube2 } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSecretInput,
  SettingsSelect,
  SettingsSegmentedControl,
} from '../primitives'

const VOLCENGINE_SPEECH_SERVICE_URL = 'https://console.volcengine.com/speech/service/'

interface MeetingDoubaoSettingsCardProps {
  settings: MeetingDoubaoSettings
  save: (updates: MeetingDoubaoSettingsUpdate) => Promise<void>
}

export function MeetingDoubaoSettingsCard({
  settings,
  save,
}: MeetingDoubaoSettingsCardProps): React.ReactElement {
  const [apiKey, setApiKey] = React.useState(settings.apiKey)
  const [appId, setAppId] = React.useState(settings.appId)
  const [accessToken, setAccessToken] = React.useState(settings.accessToken)
  const [testing, setTesting] = React.useState(false)
  const selectedResource = MEETING_DOUBAO_RESOURCES.find(
    (resource) => resource.id === settings.resourceId,
  ) ?? MEETING_DOUBAO_RESOURCES[0]

  React.useEffect(() => setApiKey(settings.apiKey), [settings.apiKey])
  React.useEffect(() => setAppId(settings.appId), [settings.appId])
  React.useEffect(() => setAccessToken(settings.accessToken), [settings.accessToken])

  const saveDrafts = React.useCallback(() => save({ apiKey, appId, accessToken }), [
    accessToken,
    apiKey,
    appId,
    save,
  ])

  const handleTest = React.useCallback(async () => {
    setTesting(true)
    try {
      await saveDrafts()
      const result = await window.electronAPI.testMeetingDoubaoSettings({
        ...settings,
        apiKey,
        appId,
        accessToken,
      })
      if (result.success) toast.success(result.message)
      else toast.error(result.message)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '测试会议转写失败')
    } finally {
      setTesting(false)
    }
  }, [accessToken, apiKey, appId, saveDrafts, settings])

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-medium text-foreground">火山引擎会议转写</h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          仅用于会议录音和上传文件，不会修改语音输入的流式识别配置。
        </p>
      </div>
      <SettingsCard>
        <SettingsSelect
          label="录音转写资源"
          description="选择当前凭据已在火山引擎开通的资源，系统会自动配置 Resource ID。"
          value={settings.resourceId}
          onValueChange={(resourceId) => {
            void save({ resourceId: resourceId as MeetingDoubaoResourceId }).catch(() => {})
          }}
          options={MEETING_DOUBAO_RESOURCES.map((resource) => ({
            value: resource.id,
            label: `${resource.name} · ${resource.id}`,
          }))}
        />
        <SettingsSegmentedControl
          label="鉴权方式"
          description="请按火山引擎控制台显示的凭据类型选择。"
          value={settings.authMode}
          onValueChange={(authMode) => {
            void save({ authMode: authMode as MeetingDoubaoAuthMode }).catch(() => {})
          }}
          options={[
            { value: 'api-key', label: '新版 APP Key' },
            { value: 'legacy', label: '旧版 APP ID + Token' },
          ]}
        />
        {settings.authMode === 'api-key' ? (
          <SettingsSecretInput
            label="APP Key"
            description="对应新版控制台的 APP Key，请不要填写方舟模型 API Key。"
            value={apiKey}
            onChange={setApiKey}
            onBlur={() => { void saveDrafts().catch(() => {}) }}
            placeholder="请输入 APP Key"
          />
        ) : (
          <>
            <SettingsInput
              label="APP ID"
              description="对应旧版控制台的 X-Api-App-Key。"
              value={appId}
              onChange={setAppId}
              onBlur={() => { void saveDrafts().catch(() => {}) }}
              placeholder="请输入 APP ID"
            />
            <SettingsSecretInput
              label="Access Token"
              description="对应旧版控制台的 X-Api-Access-Key。"
              value={accessToken}
              onChange={setAccessToken}
              onBlur={() => { void saveDrafts().catch(() => {}) }}
              placeholder="请输入 Access Token"
            />
          </>
        )}
        <SettingsRow
          label="资源说明"
          description={selectedResource.description}
        >
          <Button type="button" variant="outline" size="sm" asChild>
            <a href={VOLCENGINE_SPEECH_SERVICE_URL} target="_blank" rel="noreferrer">
              打开控制台
              <ExternalLink size={14} />
            </a>
          </Button>
        </SettingsRow>
        <SettingsRow
          label="连接测试"
          description="发送一段本地生成的短静音，验证凭据和服务权限。"
        >
          <Button type="button" variant="outline" size="sm" onClick={handleTest} disabled={testing}>
            {testing ? <Loader2 className="animate-spin" size={14} /> : <TestTube2 size={14} />}
            测试会议转写
          </Button>
        </SettingsRow>
      </SettingsCard>
    </div>
  )
}
