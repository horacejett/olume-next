import * as React from 'react'
import { toast } from 'sonner'
import type { MeetingSettings as MeetingSettingsValue } from '../../../types'
import { Loader2, Mic, Settings2, Sparkles, VoiceOne } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { SettingsSection } from './primitives'
import {
  MeetingGeneralSettings,
  MeetingRecordingSettings,
  MeetingSummarySettings,
  MeetingTranscriptionSettings,
} from './meeting-settings/MeetingSettingsSections'
import type { MeetingSettingsUpdater } from './meeting-settings/MeetingSettingsSections'

type MeetingSettingsTab = 'general' | 'recording' | 'transcription' | 'summary'

const INNER_TABS: Array<{
  id: MeetingSettingsTab
  label: string
  icon: typeof Settings2
}> = [
  { id: 'general', label: '通用', icon: Settings2 },
  { id: 'recording', label: '录音', icon: Mic },
  { id: 'transcription', label: '转写', icon: VoiceOne },
  { id: 'summary', label: '总结', icon: Sparkles },
]

interface MeetingSettingsData {
  settings: MeetingSettingsValue
}

function mergeSettings(
  current: MeetingSettingsValue,
  updates: Partial<MeetingSettingsValue>,
): MeetingSettingsValue {
  return {
    ...current,
    ...updates,
    general: { ...current.general, ...updates.general },
    recording: { ...current.recording, ...updates.recording },
    transcription: { ...current.transcription, ...updates.transcription },
    summary: { ...current.summary, ...updates.summary },
  }
}

export function MeetingSettings(): React.ReactElement {
  const [activeTab, setActiveTab] = React.useState<MeetingSettingsTab>('general')
  const [data, setData] = React.useState<MeetingSettingsData | null>(null)
  const [saving, setSaving] = React.useState(false)
  const settingsRef = React.useRef<MeetingSettingsValue | null>(null)
  const saveQueueRef = React.useRef<Promise<void>>(Promise.resolve())
  const saveRevisionRef = React.useRef(0)

  React.useEffect(() => {
    window.electronAPI.getMeetingSettings().then((settings) => {
      settingsRef.current = settings
      setData({ settings })
    }).catch((error) => {
      console.error('[会议设置] 加载失败:', error)
      toast.error('加载会议设置失败')
    })
  }, [])

  const save = React.useCallback(async (createUpdates: MeetingSettingsUpdater): Promise<void> => {
    const current = settingsRef.current
    if (!current) return
    const updates = createUpdates(current)
    const optimistic = mergeSettings(current, updates)
    settingsRef.current = optimistic
    setData((previous) => previous ? { ...previous, settings: optimistic } : previous)
    setSaving(true)

    const revision = ++saveRevisionRef.current
    const request = saveQueueRef.current.then(async () => {
      const saved = await window.electronAPI.updateMeetingSettings(updates)
      if (revision !== saveRevisionRef.current) return
      settingsRef.current = saved
      setData((previous) => previous ? { ...previous, settings: saved } : previous)
    })
    saveQueueRef.current = request.catch(() => {})

    try {
      await request
    } catch (error) {
      console.error('[会议设置] 保存失败:', error)
      toast.error('保存会议设置失败')
      if (revision === saveRevisionRef.current) {
        settingsRef.current = current
        setData((previous) => previous ? { ...previous, settings: current } : previous)
      }
    } finally {
      if (revision === saveRevisionRef.current) setSaving(false)
    }
  }, [])

  if (!data) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="animate-spin" size={16} />
        正在加载会议设置…
      </div>
    )
  }

  const commonProps = { settings: data.settings, save }

  return (
    <div className="space-y-5">
      <SettingsSection
        title="会议"
        description="设置会议录音、转写和总结方式。"
        action={saving
          ? <span className="text-xs text-muted-foreground">正在保存…</span>
          : undefined}
      >
        <nav className="grid grid-cols-4 gap-2 rounded-2xl bg-muted/40 p-1.5" aria-label="会议设置分类">
          {INNER_TABS.map((tab) => {
            const Icon = tab.icon
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'flex h-10 items-center justify-center gap-2 rounded-xl text-sm transition-colors',
                  activeTab === tab.id
                    ? 'bg-background font-medium text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon size={15} />
                {tab.label}
              </button>
            )
          })}
        </nav>
      </SettingsSection>

      {activeTab === 'general' && <MeetingGeneralSettings {...commonProps} />}
      {activeTab === 'recording' && <MeetingRecordingSettings {...commonProps} />}
      {activeTab === 'transcription' && (
        <MeetingTranscriptionSettings />
      )}
      {activeTab === 'summary' && (
        <MeetingSummarySettings {...commonProps} />
      )}
    </div>
  )
}
