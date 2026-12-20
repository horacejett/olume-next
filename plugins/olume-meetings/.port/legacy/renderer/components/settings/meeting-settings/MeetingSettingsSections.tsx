import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogDescription,
  AlertDialogTitle, AlertDialogFooter, AlertDialogAction, AlertDialogCancel } from '@/components/ui/alert-dialog'
import * as React from 'react'
import type { MeetingSettings } from '../../../../types'
import { FolderOpen } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsToggle,
} from '../primitives'
import { mountSettings } from '../../../../../../settings-form.js'
import { translations } from '../../../../../../locale.js'

export type MeetingSettingsUpdater = (
  current: MeetingSettings,
) => Partial<MeetingSettings>

interface CommonSectionProps {
  settings: MeetingSettings
  save: (updater: MeetingSettingsUpdater) => Promise<void>
}

const SUMMARY_LANGUAGE_OPTIONS = [
  { value: 'auto', label: '跟随逐字稿主要语言' },
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: '英语' },
  { value: 'ja', label: '日语' },
]

const TEMPLATE_OPTIONS = [
  { value: 'standard', label: '标准会议纪要' },
  { value: 'decision', label: '决策复盘' },
  { value: 'project-sync', label: '项目同步' },
  { value: 'interview', label: '访谈 / 面试' },
]

export function MeetingGeneralSettings({ settings, save }: CommonSectionProps): React.ReactElement {
  const [defaultTitle, setDefaultTitle] = React.useState(settings.general.defaultTitle)
  React.useEffect(() => setDefaultTitle(settings.general.defaultTitle), [settings.general.defaultTitle])

  return (
    <SettingsSection title="通用" description="设置会议名称、状态提醒和导入旧版归档。">
      <SettingsCard>
        <SettingsInput
          label="默认会议名称"
          description="留空时按开始时间自动命名，例如“会议 09/02 17:30”。"
          value={defaultTitle}
          onChange={setDefaultTitle}
          onBlur={() => {
            if (defaultTitle === settings.general.defaultTitle) return
            void save((current) => ({ general: { ...current.general, defaultTitle } }))
          }}
          placeholder="按开始时间自动命名"
        />
        <SettingsToggle
          label="会议状态提醒"
          description="录音开始和结束时在会议插件中提醒。"
          checked={settings.general.notificationsEnabled}
          onCheckedChange={(notificationsEnabled) => save((current) => ({
            general: { ...current.general, notificationsEnabled },
          }))}
        />
        <SettingsRow label="旧版归档" description="从旧版会议目录导入录音、逐字稿和总结。现有文件不会被修改。">
          <Button type="button" variant="outline" size="sm" onClick={() => window.electronAPI.openMeetingStorage()}>
            <FolderOpen size={15} />
            导入旧版归档
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  )
}

export function MeetingRecordingSettings({ settings, save }: CommonSectionProps): React.ReactElement {
  const [confirm, setConfirm] = React.useState(false)
  const setRetention = (saveAudio: boolean) => save((current) => ({
    recording: { ...current.recording, saveAudio, discardSince: saveAudio ? 0 : Date.now() },
  }))
  return (
    <SettingsSection title="录音" description="可在本机浏览器的录音页选择麦克风。">
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>自动转写成功后删除新录音？</AlertDialogTitle>
            <AlertDialogDescription>
              仅处理以后新录制或导入并自动转写成功的会议。插件将永久删除自己的音频副本，无法再回听或重新转写。逐字稿、纪要、已有会议和导入源文件会保留。请事先另存需要的录音。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>继续保留</AlertDialogCancel>
            <AlertDialogAction onClick={() => void setRetention(false)}>启用自动清理</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SettingsCard>
        <SettingsToggle
          label="保存会议录音"
          description="默认保留本机副本。关闭后仅自动清理新会议中自动转写成功的录音。中断、失败和无语音时保留音频。"
          checked={settings.recording.saveAudio}
          onCheckedChange={(saveAudio) => saveAudio ? void setRetention(true) : setConfirm(true)}
        />
        <SettingsToggle
          label="回声消除"
          description="减少扬声器声音被麦克风再次录入。"
          checked={settings.recording.echoCancellation}
          onCheckedChange={(echoCancellation) => save((current) => ({
            recording: { ...current.recording, echoCancellation },
          }))}
        />
        <SettingsToggle
          label="噪声抑制"
          description="减少风扇声等持续环境噪声。"
          checked={settings.recording.noiseSuppression}
          onCheckedChange={(noiseSuppression) => save((current) => ({
            recording: { ...current.recording, noiseSuppression },
          }))}
        />
        <SettingsToggle
          label="自动增益"
          description="自动调整麦克风输入音量，使说话声更稳定。"
          checked={settings.recording.autoGainControl}
          onCheckedChange={(autoGainControl) => save((current) => ({
            recording: { ...current.recording, autoGainControl },
          }))}
        />
      </SettingsCard>
      <div className="mt-3 rounded-xl bg-muted/45 px-4 py-3 text-xs leading-5 text-muted-foreground">
        音频处理效果取决于麦克风、系统和设备驱动的支持情况。
      </div>
    </SettingsSection>
  )
}

export function MeetingTranscriptionSettings(): React.ReactElement {
  const form = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!form.current) return
    const target = form.current
    mountSettings(target, () => translations['zh-CN'])
    return () => target.replaceChildren()
  }, [])
  return <div ref={form} className="text-sm" />
}

export function MeetingSummarySettings({ settings, save }: CommonSectionProps): React.ReactElement {
  return (
    <SettingsSection title="总结" description="生成总结时，逐字稿会发送给 OLUME 已配置的文本模型。">
      <SettingsCard>
        <SettingsToggle
          label="自动生成会议总结"
          description="转写完成后生成会议概览、关键要点、决策和行动项。"
          checked={settings.summary.autoGenerate}
          onCheckedChange={(autoGenerate) => save((current) => ({
            summary: { ...current.summary, autoGenerate },
          }))}
        />
        <SettingsSelect
          label="纪要模板"
          description="按会议场景调整总结重点和结构。"
          value={settings.summary.templateId}
          onValueChange={(templateId) => save((current) => ({
            summary: {
              ...current.summary,
              templateId: templateId as MeetingSettings['summary']['templateId'],
            },
          }))}
          options={TEMPLATE_OPTIONS}
        />
        <SettingsSelect
          label="总结语言"
          description="默认跟随逐字稿，也可固定输出语言。"
          value={settings.summary.language}
          onValueChange={(language) => save((current) => ({
            summary: { ...current.summary, language },
          }))}
          options={SUMMARY_LANGUAGE_OPTIONS}
        />
      </SettingsCard>
    </SettingsSection>
  )
}
