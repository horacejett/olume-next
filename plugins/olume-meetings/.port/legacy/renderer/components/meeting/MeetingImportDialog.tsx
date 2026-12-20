import * as React from 'react'
import { toast } from 'sonner'
import { AlertCircle, Loader2, Upload, VoiceOne, X } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import type { MeetingAudioSelection, MeetingRecord } from '../../../types'

interface MeetingImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onComplete: (meeting: MeetingRecord) => Promise<void>
  initialSelection?: MeetingAudioSelection | null
}

type ImportState = 'selecting' | 'ready' | 'importing' | 'error'

function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

function formatDuration(durationMs: number): string {
  const totalSeconds = Math.floor(durationMs / 1_000)
  const hours = Math.floor(totalSeconds / 3_600)
  const minutes = Math.floor((totalSeconds % 3_600) / 60)
  const seconds = totalSeconds % 60
  const minuteText = hours > 0 ? String(minutes).padStart(2, '0') : String(minutes)
  return `${hours > 0 ? `${hours}:` : ''}${minuteText}:${String(seconds).padStart(2, '0')}`
}

export function MeetingImportDialog({
  open,
  onOpenChange,
  onComplete,
  initialSelection,
}: MeetingImportDialogProps): React.ReactElement {
  const [state, setState] = React.useState<ImportState>('selecting')
  const [selection, setSelection] = React.useState<MeetingAudioSelection | null>(null)
  const [title, setTitle] = React.useState('')
  const [errorMessage, setErrorMessage] = React.useState('')
  const [speakerSupported, setSpeakerSupported] = React.useState(false)
  const [speakerDiarization, setSpeakerDiarization] = React.useState(false)
  const [providerLoading, setProviderLoading] = React.useState(false)
  const openSequenceRef = React.useRef(0)
  const providerSequenceRef = React.useRef(0)

  const chooseAudio = React.useCallback(async (): Promise<void> => {
    const sequence = ++openSequenceRef.current
    setState('selecting')
    setErrorMessage('')
    try {
      const selected = await window.electronAPI.selectMeetingAudio()
      if (sequence !== openSequenceRef.current) return
      if (!selected) {
        onOpenChange(false)
        return
      }
      setSelection(selected)
      setTitle(selected.title)
      setState('ready')
    } catch (error) {
      if (sequence !== openSequenceRef.current) return
      setErrorMessage(error instanceof Error ? error.message : '读取录音文件失败')
      setState('error')
    }
  }, [onOpenChange])

  React.useEffect(() => {
    if (!open) {
      openSequenceRef.current += 1
      providerSequenceRef.current += 1
      return
    }
    setSelection(null)
    setTitle('')
    setSpeakerSupported(false)
    setProviderLoading(true)
    if (initialSelection) {
      setSelection(initialSelection)
      setTitle(initialSelection.title)
      setState('ready')
    } else {
      void chooseAudio()
    }
    const sequence = ++providerSequenceRef.current
    void Promise.all([
      window.electronAPI.getMeetingSettings(),
      window.electronAPI.getMeetingProviderCatalog(),
    ]).then(([settings, catalog]) => {
      if (sequence !== providerSequenceRef.current) return
      const providers = catalog.transcriptionProviders.filter((provider) => provider.supportsFileTranscription)
      const provider = settings.transcription.providerId
        ? providers.find((option) => option.id === settings.transcription.providerId)
        : providers.find((option) => option.status === 'ready')
      const supported = provider?.supportsDiarization === true
      setSpeakerSupported(supported)
      setSpeakerDiarization(supported && settings.transcription.speakerDiarization)
    }).catch((error) => console.error('[会议] 读取说话人识别能力失败:', error))
      .finally(() => {
        if (sequence === providerSequenceRef.current) setProviderLoading(false)
      })
  }, [chooseAudio, initialSelection, open])

  const startImport = async (): Promise<void> => {
    if (!selection || state !== 'ready') return
    setState('importing')
    setErrorMessage('')
    try {
      const meeting = await window.electronAPI.importMeetingAudio({
        selectionId: selection.id,
        title: title.trim() || selection.title,
        speakerDiarization: speakerSupported ? speakerDiarization : undefined,
      })
      onOpenChange(false)
      void onComplete(meeting).catch((error) => {
        console.error('[会议] 打开已导入录音失败:', error)
        toast.warning('录音已导入，可在历史会议中查看处理进度')
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '录音导入失败'
      if (message.includes('已取消')) {
        onOpenChange(false)
        return
      }
      setErrorMessage(message)
      setState('error')
    }
  }

  const cancelImport = async (): Promise<void> => {
    if (state === 'importing') await window.electronAPI.cancelMeetingImport()
    onOpenChange(false)
  }

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen && state === 'importing') return
    onOpenChange(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-lg" hideClose={state === 'importing'}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {state === 'importing' ? <Loader2 className="animate-spin text-primary" size={19} /> : <Upload className="text-primary" size={19} />}
            {state === 'importing' ? '正在导入录音' : '导入录音'}
          </DialogTitle>
          <DialogDescription>
            可选择 MP3、MP4、M4A、WAV、MPEG、MPGA 和 WebM，以及 Ogg。原文件不会被修改。开启自动转写后，录音会发送至所选服务。
          </DialogDescription>
        </DialogHeader>

        <div className="py-2">
          {state === 'selecting' && (
            <div className="flex min-h-44 flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
              <Loader2 className="animate-spin" size={24} />
              正在读取音频信息…
            </div>
          )}

          {selection && (state === 'ready' || state === 'importing') && (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-2xl bg-muted/55 p-4">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <VoiceOne size={21} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{selection.fileName}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {selection.format} · {formatDuration(selection.durationMs)} · {formatFileSize(selection.sizeBytes)}
                  </p>
                </div>
              </div>
              <div>
                <label htmlFor="meeting-import-title" className="mb-1.5 block text-xs font-medium text-muted-foreground">会议名称</label>
                <Input
                  id="meeting-import-title"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  disabled={state === 'importing'}
                  maxLength={120}
                  className="h-10 rounded-xl"
                />
              </div>
              {speakerSupported && (
                <div className="flex items-center justify-between gap-4 rounded-xl bg-muted/45 px-4 py-3">
                  <div>
                    <label htmlFor="meeting-import-speakers" className="text-sm font-medium">区分说话人</label>
                    <p className="mt-1 text-xs text-muted-foreground">逐字稿会标注匿名说话人，完成后可修改名称。</p>
                  </div>
                  <Switch
                    id="meeting-import-speakers"
                    checked={speakerDiarization}
                    onCheckedChange={setSpeakerDiarization}
                    disabled={state === 'importing'}
                  />
                </div>
              )}
              {state === 'importing' && (
                <div className="rounded-xl bg-primary/8 px-4 py-3 text-xs leading-5 text-muted-foreground">
                  正在保存录音副本。完成后将按会议设置处理。
                </div>
              )}
            </div>
          )}

          {state === 'error' && (
            <div className="flex min-h-36 items-start gap-3 rounded-2xl bg-destructive/8 px-4 py-4 text-sm text-destructive">
              <AlertCircle className="mt-0.5 shrink-0" size={18} />
              <div>
                <p className="font-medium">无法导入这份录音</p>
                <p className="mt-1 text-xs leading-5">{errorMessage}</p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          {state === 'ready' && (
            <>
              <Button type="button" variant="outline" onClick={chooseAudio}>重新选择</Button>
              <Button type="button" onClick={() => { void startImport() }} disabled={!selection || providerLoading}>导入录音</Button>
            </>
          )}
          {state === 'importing' && (
            <Button type="button" variant="outline" onClick={() => { void cancelImport() }}>
              <X size={15} />
              取消导入
            </Button>
          )}
          {state === 'error' && (
            <>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>关闭</Button>
              <Button type="button" onClick={chooseAudio}>重新选择</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
