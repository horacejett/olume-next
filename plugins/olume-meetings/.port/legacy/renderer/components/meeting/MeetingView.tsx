import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import { Clock, Mic, Settings, Upload } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { meetingPageAtom, meetingRecordingActiveAtom } from '@/atoms/meeting-atoms'
import { settingsOpenAtom, settingsTabAtom } from '@/atoms/settings-tab'
import { Button } from '@/components/ui/button'
import { MeetingDetailView } from './MeetingDetailView'
import { MeetingFocusView } from './MeetingFocusView'
import { MeetingHistoryView } from './MeetingHistoryView'
import { MeetingImportDialog } from './MeetingImportDialog'
import { MeetingImportDropOverlay } from './MeetingImportDropOverlay'
import { useMeetingRuntime } from './MeetingRuntimeProvider'
import type { MeetingAudioSelection } from '../../../types'

export function MeetingView(): React.ReactElement {
  const [page, setPage] = useAtom(meetingPageAtom)
  const recordingActive = useAtomValue(meetingRecordingActiveAtom)
  const setSettingsOpen = useSetAtom(settingsOpenAtom)
  const setSettingsTab = useSetAtom(settingsTabAtom)
  const { openMeeting, refreshMeetings } = useMeetingRuntime()
  const [importOpen, setImportOpen] = React.useState(false)
  const [importSelection, setImportSelection] = React.useState<MeetingAudioSelection | null>(null)
  const [draggingAudio, setDraggingAudio] = React.useState(false)
  const dragDepthRef = React.useRef(0)

  const openAudioPicker = React.useCallback((): void => {
    setImportSelection(null)
    setImportOpen(true)
  }, [])

  const handleImportOpenChange = React.useCallback((nextOpen: boolean): void => {
    setImportOpen(nextOpen)
    if (!nextOpen) setImportSelection(null)
  }, [])

  const hasDraggedFiles = (event: React.DragEvent): boolean => (
    Array.from(event.dataTransfer.types).includes('Files')
  )

  const handleDrop = async (event: React.DragEvent): Promise<void> => {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepthRef.current = 0
    setDraggingAudio(false)
    if (recordingActive) {
      toast.info('请结束当前录音后再导入文件')
      return
    }
    const files = Array.from(event.dataTransfer.files)
    if (files.length !== 1) {
      toast.info('请每次拖入一份录音')
      return
    }
    try {
      const selection = await window.electronAPI.selectDroppedMeetingAudio(files[0]!)
      setImportSelection(selection)
      setImportOpen(true)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法读取拖入的录音')
    }
  }

  const openMeetingSettings = (): void => {
    setSettingsTab('meeting')
    setSettingsOpen(true)
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col overflow-hidden bg-gradient-to-b from-background to-muted/18"
      onDragEnter={(event) => {
        if (!hasDraggedFiles(event) || recordingActive) return
        dragDepthRef.current += 1
        setDraggingAudio(true)
      }}
      onDragLeave={(event) => {
        if (!hasDraggedFiles(event)) return
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDraggingAudio(false)
      }}
      onDragOver={(event) => {
        if (!hasDraggedFiles(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = recordingActive ? 'none' : 'copy'
      }}
      onDrop={(event) => { void handleDrop(event) }}
    >
      <header className="titlebar-no-drag flex shrink-0 items-end gap-5 px-7 pb-3 pt-11">
        <div className="mr-3 flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Mic size={18} />
          </span>
          <h1 className="text-xl font-semibold tracking-tight">会议</h1>
        </div>
        <nav className="flex items-center gap-1 rounded-xl bg-muted/50 p-1" aria-label="会议页面">
          <button
            type="button"
            onClick={() => setPage('live')}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs transition-colors',
              page === 'live' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Mic size={14} />
            录音
            {recordingActive && <span className="size-1.5 rounded-full bg-destructive" />}
          </button>
          <button
            type="button"
            onClick={() => setPage('history')}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs transition-colors',
              page === 'history' || page === 'detail' ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Clock size={14} />
            历史会议
          </button>
        </nav>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={recordingActive}
          onClick={openAudioPicker}
          className="ml-auto"
        >
          <Upload size={15} />
          上传录音
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={openMeetingSettings}
          aria-label="会议设置"
        >
          <Settings size={16} />
          设置
        </Button>
      </header>

      {page === 'live'
        ? <MeetingFocusView onImportAudio={openAudioPicker} />
        : page === 'history' ? <MeetingHistoryView /> : <MeetingDetailView />}
      <MeetingImportDropOverlay visible={draggingAudio} />
      <MeetingImportDialog
        open={importOpen}
        initialSelection={importSelection}
        onOpenChange={handleImportOpenChange}
        onComplete={async (meeting) => {
          await refreshMeetings()
          await openMeeting(meeting.id)
          toast.success(meeting.transcriptStatus === 'processing' ? '录音已导入，正在后台转写' : '已打开会议归档')
        }}
      />
    </div>
  )
}
