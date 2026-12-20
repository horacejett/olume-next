import * as React from 'react'
import { useAtom, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import {
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Trash2,
  VoiceOne,
} from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  meetingPageAtom,
  selectedMeetingAtom,
  selectedMeetingIdAtom,
} from '@/atoms/meeting-atoms'
import type { MeetingRecord, MeetingSummary } from '../../../types'
import { formatMeetingTranscriptForClipboard } from '../../../lib/meeting-transcript'
import { useMeetingRuntime } from './MeetingRuntimeProvider'
import { MeetingTranscriptList } from './MeetingTranscriptList'
import { MeetingAudioPlayer, type MeetingAudioPlayerHandle } from './MeetingAudioPlayer'

function SummarySection({ title, items }: { title: string; items: string[] }): React.ReactElement | null {
  if (items.length === 0) return null
  return (
    <section>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <ul className="mt-2 space-y-2">
        {items.map((item, index) => (
          <li key={`${title}-${index}`} className="flex gap-2 text-sm leading-6 text-foreground/80">
            <span className="mt-2 size-1.5 shrink-0 rounded-full bg-primary/70" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface SummaryGenerateButtonProps {
  hasSummary: boolean
  busy: boolean
  disabled: boolean
  usesRequirements?: boolean
  variant: 'default' | 'outline'
  onClick: () => void
}

function SummaryGenerateButton({
  hasSummary,
  busy,
  disabled,
  usesRequirements = false,
  variant,
  onClick,
}: SummaryGenerateButtonProps): React.ReactElement {
  let idleLabel = hasSummary ? '重新生成' : '生成总结'
  if (usesRequirements) {
    idleLabel = hasSummary ? '按此要求重新生成' : '按此要求生成'
  }
  return (
    <Button type="button" variant={variant} size="sm" disabled={disabled} onClick={onClick}>
      {busy ? <Loader2 className="animate-spin" size={15} /> : <RefreshCw size={15} />}
      {busy ? '正在生成' : idleLabel}
    </Button>
  )
}

export function MeetingDetailView(): React.ReactElement {
  const [meeting, setMeeting] = useAtom(selectedMeetingAtom)
  const setMeetingId = useSetAtom(selectedMeetingIdAtom)
  const setMeetingPage = useSetAtom(meetingPageAtom)
  const { refreshMeetings } = useMeetingRuntime()
  const [title, setTitle] = React.useState(meeting?.title ?? '')
  const [customPrompt, setCustomPrompt] = React.useState('')
  const [generating, setGenerating] = React.useState(false)
  const [retranscribing, setRetranscribing] = React.useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false)
  const [playbackTimeMs, setPlaybackTimeMs] = React.useState(0)
  const audioPlayerRef = React.useRef<MeetingAudioPlayerHandle | null>(null)

  React.useEffect(() => {
    setTitle(meeting?.title ?? '')
    setPlaybackTimeMs(0)
  }, [meeting?.id, meeting?.title])

  if (!meeting) {
    return (
      <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
        会议不存在或已被删除
      </div>
    )
  }

  const saveTitle = async (): Promise<void> => {
    const normalized = title.trim()
    if (!normalized) {
      setTitle(meeting.title)
      return
    }
    if (normalized === meeting.title) return
    const updated = await window.electronAPI.updateMeeting({ meetingId: meeting.id, title: normalized })
    setMeeting(updated)
    await refreshMeetings()
  }

  const generateSummary = async (): Promise<void> => {
    setGenerating(true)
    try {
      const result = await window.electronAPI.generateMeetingSummary({
        meetingId: meeting.id,
        customPrompt: customPrompt.trim() || undefined,
      })
      setMeeting(result.meeting)
      await refreshMeetings()
      toast.success('会议总结已生成')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '生成会议总结失败')
    } finally {
      setGenerating(false)
    }
  }

  const updateSummary = async (summary: MeetingSummary): Promise<void> => {
    const updated = await window.electronAPI.updateMeeting({
      meetingId: meeting.id,
      summary,
      summaryStatus: 'completed',
    })
    setMeeting(updated)
  }

  const retranscribe = async (): Promise<void> => {
    setRetranscribing(true)
    setMeeting({ ...meeting, transcriptStatus: 'processing', errorMessage: undefined })
    try {
      const updated = meeting.source === 'import'
        ? await window.electronAPI.retryImportedMeetingProcessing({ meetingId: meeting.id })
        : await window.electronAPI.retranscribeMeeting({ meetingId: meeting.id })
      setMeeting(updated)
      await refreshMeetings()
      toast.success(meeting.source === 'import' ? '正在后台重新转写' : '逐字稿已更新')
    } catch (error) {
      const latest = await window.electronAPI.getMeeting(meeting.id)
      if (latest) setMeeting(latest)
      toast.error(error instanceof Error ? error.message : '重新转写失败')
    } finally {
      setRetranscribing(false)
    }
  }

  const renameSpeaker = async (speakerId: string, name: string): Promise<void> => {
    const updated = await window.electronAPI.renameMeetingSpeaker({ meetingId: meeting.id, speakerId, name })
    setMeeting(updated)
    await refreshMeetings()
  }

  const cancelProcessing = async (): Promise<void> => {
    await window.electronAPI.cancelMeetingProcessing({ meetingId: meeting.id })
    const updated = await window.electronAPI.getMeeting(meeting.id)
    if (updated) setMeeting(updated)
    await refreshMeetings()
  }

  const deleteCurrentMeeting = async (): Promise<void> => {
    await window.electronAPI.deleteMeeting(meeting.id)
    setMeeting(null)
    setMeetingId(null)
    setMeetingPage('history')
    await refreshMeetings()
    toast.success('会议已删除')
  }

  const summaryBusy = generating || meeting.summaryStatus === 'processing'
  const summaryActionDisabled = summaryBusy || meeting.transcript.length === 0

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-3 px-6 py-3 max-[1160px]:px-4">
        <Button type="button" variant="ghost" size="icon" onClick={() => setMeetingPage('history')} aria-label="返回历史会议">
          <ArrowLeft size={17} />
        </Button>
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => saveTitle().catch(error => toast.error(error.message))}
          className="h-9 min-w-0 max-w-md flex-1 border-transparent bg-transparent px-2 text-lg font-semibold shadow-none hover:bg-muted/50 focus-visible:bg-background"
          aria-label="会议标题"
          maxLength={120}
        />
        <div className="ml-auto flex items-center gap-1.5 max-[1160px]:w-full max-[1160px]:flex-wrap max-[1160px]:justify-end">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={meeting.transcript.length === 0}
            onClick={() => window.meetingAPI.copyText(formatMeetingTranscriptForClipboard(meeting.transcript), '逐字稿已复制')}
          >
            <Copy size={15} />
            复制逐字稿
          </Button>
          {meeting.source === 'import' && (meeting.transcriptStatus === 'processing' || meeting.summaryStatus === 'processing') && (
            <Button type="button" variant="outline" size="sm" onClick={() => {
              void cancelProcessing().catch((error) => toast.error(error instanceof Error ? error.message : '取消处理失败'))
            }}>
              {meeting.transcriptStatus === 'processing' ? '取消转写' : '取消总结'}
            </Button>
          )}
          {meeting.recordingFileName && (
            <Button type="button" variant="outline" size="sm" disabled={retranscribing || meeting.transcriptStatus === 'processing' || meeting.summaryStatus === 'processing'} onClick={retranscribe} title="使用当前会议转写设置重新识别录音">
              {retranscribing ? <Loader2 className="animate-spin" size={15} /> : <VoiceOne size={15} />}
              {meeting.transcript.length ? '重新转写' : '转写'}
            </Button>
          )}
          <Button type="button" disabled={!meeting.summary} variant="outline" size="sm" onClick={() => window.electronAPI.copyMeetingSummary(meeting)}>
            <Copy size={15} />
            复制总结
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDeleteDialogOpen(true)} className="text-destructive">
            <Trash2 size={15} />
            删除
          </Button>
        </div>
      </header>

      {meeting.errorMessage && (
        <div className="mx-6 mb-3 rounded-xl bg-destructive/8 px-4 py-2.5 text-xs text-destructive">
          {meeting.errorMessage}
        </div>
      )}

      {meeting.recordingFileName && (
        <MeetingAudioPlayer
          ref={audioPlayerRef}
          meetingId={meeting.id}
          durationMs={meeting.durationMs}
          onTimeChange={(seconds) => setPlaybackTimeMs(seconds * 1_000)}
        />
      )}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(300px,0.78fr)_minmax(390px,1.22fr)] gap-3 px-5 pb-5 max-[1160px]:block max-[1160px]:overflow-y-auto max-[1160px]:px-4">
        <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl bg-card/70 shadow-[0_12px_38px_-30px_rgba(0,0,0,0.45)] max-[1160px]:mb-3 max-[1160px]:h-[420px] max-[1160px]:min-h-[420px]">
          <div className="flex items-center justify-between px-5 py-4">
            <div>
              <h2 className="text-sm font-semibold">逐字稿</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {meeting.transcript.length} 个分段{meeting.approximateTime && " · 时间为估算值"}
                {meeting.transcript.some((segment) => segment.speakerId) && ' · 改名会同步本场会议的说话人标注'}
              </p>
            </div>
            <span className="rounded-full bg-muted px-2.5 py-1 text-[10px] text-muted-foreground">
              {meeting.transcriptStatus === 'completed'
                ? '已完成'
                : meeting.transcriptStatus === 'error'
                  ? '转写失败'
                  : meeting.transcriptStatus === 'processing' ? '正在转写' : '待转写'}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2">
            <MeetingTranscriptList
              segments={meeting.transcript}
              emptyMessage={meeting.transcriptStatus === 'processing'
                ? '正在后台转写录音，完成后会显示逐字稿。'
                : '这场会议还没有逐字稿。'}
              onRenameSpeaker={renameSpeaker}
              currentTimeMs={meeting.recordingFileName ? playbackTimeMs : undefined}
              onSeek={meeting.recordingFileName
                ? (startMs) => audioPlayerRef.current?.seekTo(startMs / 1_000)
                : undefined}
            />
          </div>
          <div className="p-3">
            <label htmlFor="meeting-summary-requirements" className="mb-1.5 block text-xs font-medium text-muted-foreground">
              总结要求（可选）
            </label>
            <Textarea
              id="meeting-summary-requirements"
              value={customPrompt}
              onChange={(event) => setCustomPrompt(event.target.value)}
              placeholder="补充总结要求，例如重点关注决策和行动项"
              aria-label="补充总结要求"
              className="min-h-20 resize-none rounded-xl bg-background/75 text-xs"
              maxLength={4000}
            />
            <div className="mt-2 flex justify-end">
              <SummaryGenerateButton
                hasSummary={Boolean(meeting.summary)}
                busy={summaryBusy}
                disabled={summaryActionDisabled}
                usesRequirements
                variant="default"
                onClick={() => { void generateSummary() }}
              />
            </div>
          </div>
        </section>

        <section className="min-h-0 overflow-y-auto rounded-2xl bg-card/80 p-6 shadow-[0_12px_38px_-30px_rgba(0,0,0,0.45)] max-[1160px]:overflow-visible max-[1160px]:p-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold">会议总结</h2>
              <p className="mt-1 text-xs text-muted-foreground">使用 OLUME 文本模型和会议设置中的模板、语言生成。</p>
            </div>
            <SummaryGenerateButton
              hasSummary={Boolean(meeting.summary)}
              busy={summaryBusy}
              disabled={summaryActionDisabled}
              variant={meeting.summary ? 'outline' : 'default'}
              onClick={() => { void generateSummary() }}
            />
          </div>

          {!meeting.summary ? (
            <div className="flex min-h-80 flex-col items-center justify-center text-center">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <RefreshCw size={20} />
              </div>
              <p className="mt-4 text-sm font-medium">
                {meeting.summaryStatus === 'processing'
                  ? '正在后台生成会议总结'
                  : meeting.summaryStatus === 'error' ? '会议总结生成失败' : '还没有会议总结'}
              </p>
              <p className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">
                {meeting.summaryStatus === 'error'
                  ? '请检查总结模型设置，然后点击“生成总结”重试。'
                  : '生成后会显示会议概览、关键要点、决策、行动项和主题，并保存在本地会议目录。'}
              </p>
            </div>
          ) : (
            <div className="mt-6 space-y-7">
              <section>
                <h3 className="text-sm font-semibold">会议概览</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-foreground/80">{meeting.summary.overview}</p>
              </section>
              <SummarySection title="关键要点" items={meeting.summary.keyPoints} />
              <SummarySection title="决策" items={meeting.summary.decisions} />
              {meeting.summary.actionItems.length > 0 && (
                <section>
                  <h3 className="text-sm font-semibold">行动项</h3>
                  <div className="mt-2 space-y-2">
                    {meeting.summary.actionItems.map((item) => (
                      <label key={item.id} className="flex cursor-pointer gap-3 rounded-xl bg-muted/45 px-3 py-2.5 text-sm">
                        <input
                          type="checkbox"
                          checked={item.completed}
                          onChange={(event) => {
                            if (!meeting.summary) return
                            const actionItems = meeting.summary.actionItems.map((existing) => (
                              existing.id === item.id ? { ...existing, completed: event.target.checked } : existing
                            ))
                            updateSummary({ ...meeting.summary, actionItems }).catch(console.error)
                          }}
                          className="mt-1 size-4 accent-primary"
                        />
                        <span className={item.completed ? 'text-muted-foreground line-through' : 'text-foreground/85'}>
                          {item.text}
                          {(item.assignee || item.dueDate) && (
                            <span className="mt-1 block text-xs text-muted-foreground">
                              {[item.assignee, item.dueDate].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </span>
                      </label>
                    ))}
                  </div>
                </section>
              )}
              <SummarySection title="主题" items={meeting.summary.topics} />
              <div className="flex items-center gap-2 pt-2 text-[11px] text-muted-foreground">
                <Check size={13} />
                {meeting.summary.modelId} · {new Date(meeting.summary.generatedAt).toLocaleString('zh-CN')}
              </div>
            </div>
          )}
        </section>
      </div>

      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这场会议？</AlertDialogTitle>
            <AlertDialogDescription>
              「{meeting.title}」的逐字稿、总结和已保存的录音将被永久删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>保留会议</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { void deleteCurrentMeeting().catch(window.meetingAPI.reportError) }}
            >
              删除会议
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
