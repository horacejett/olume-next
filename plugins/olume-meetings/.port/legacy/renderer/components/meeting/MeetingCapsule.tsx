import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Loader2, Maximize2, Pause, Play, Square, VoiceOne } from '@/lib/icons'
import { cn } from '@/lib/utils'
import {
  meetingCapsulePositionAtom,
  meetingPageAtom,
  meetingRecordingActiveAtom,
  meetingRuntimeAtom,
} from '@/atoms/meeting-atoms'
import { settingsOpenAtom } from '@/atoms/settings-tab'
import { formatMeetingTimestamp } from '@/lib/meeting-transcript'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMeetingRuntime } from './MeetingRuntimeProvider'

const CAPSULE_WIDTH = 196
const CAPSULE_HEIGHT = 44
const VIEWPORT_MARGIN = 16
function clampPosition(x: number, y: number): { x: number; y: number } {
  return {
    x: Math.max(VIEWPORT_MARGIN, Math.min(window.innerWidth - CAPSULE_WIDTH - VIEWPORT_MARGIN, x)),
    y: Math.max(56, Math.min(window.innerHeight - CAPSULE_HEIGHT - VIEWPORT_MARGIN, y)),
  }
}

export function MeetingCapsule(): React.ReactElement | null {
  const runtime = useAtomValue(meetingRuntimeAtom)
  const recordingActive = useAtomValue(meetingRecordingActiveAtom)
  const page = useAtomValue(meetingPageAtom)
  const settingsOpen = useAtomValue(settingsOpenAtom)
  const [position, setPosition] = useAtom(meetingCapsulePositionAtom)
  const { pauseMeeting, resumeMeeting, showLiveMeeting, stopMeeting } = useMeetingRuntime()
  const dragRef = React.useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null)

  const fitOpenWorkspaces = React.useCallback((current: { x: number; y: number }) => {
    let next = current.x < 0
      ? clampPosition(window.innerWidth - CAPSULE_WIDTH - 24, 72)
      : clampPosition(current.x, current.y)
    return next
  }, [])

  React.useEffect(() => {
    setPosition(fitOpenWorkspaces)
  }, [fitOpenWorkspaces, setPosition])

  React.useEffect(() => {
    const handleResize = (): void => setPosition(fitOpenWorkspaces)
    window.addEventListener('resize', handleResize)
    return () => window.removeEventListener('resize', handleResize)
  }, [fitOpenWorkspaces, setPosition])

  const focused = page === 'live' && !settingsOpen
  if (!recordingActive || focused || position.x < 0) return null

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if ((event.target as HTMLElement).closest('button')) return
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - position.x,
      offsetY: event.clientY - position.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const drag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const state = dragRef.current
    if (!state || state.pointerId !== event.pointerId) return
    setPosition(clampPosition(event.clientX - state.offsetX, event.clientY - state.offsetY))
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null
  }

  const openFocus = (): void => {
    showLiveMeeting()
  }
  const paused = runtime.status === 'paused'
  const busy = runtime.status === 'preparing' || runtime.status === 'stopping'

  return (
    <div
      role="status"
      aria-label="会议录音进行中"
      onPointerDown={beginDrag}
      onPointerMove={drag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className="titlebar-no-drag fixed z-[10020] flex h-11 w-[196px] cursor-grab items-center gap-1 rounded-full bg-background/96 px-2 shadow-[0_14px_42px_-14px_rgba(0,0,0,0.48)] ring-1 ring-border/55 backdrop-blur-xl active:cursor-grabbing"
      style={{ left: position.x, top: position.y }}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
        {busy ? <Loader2 className="animate-spin" size={14} /> : <VoiceOne size={15} />}
      </span>
      <span className="min-w-12 flex-1 text-center text-xs font-medium tabular-nums">
        {formatMeetingTimestamp(runtime.elapsedMs)}
      </span>
      <CapsuleButton label={paused ? '继续录音' : '暂停录音'} onClick={paused ? resumeMeeting : pauseMeeting} disabled={busy}>
        {paused ? <Play size={13} /> : <Pause size={13} />}
      </CapsuleButton>
      <CapsuleButton label="返回会议" onClick={openFocus}>
        <Maximize2 size={13} />
      </CapsuleButton>
      <CapsuleButton label="停止并保存录音" onClick={stopMeeting} disabled={busy} destructive>
        <Square size={11} />
      </CapsuleButton>
    </div>
  )
}

function CapsuleButton({
  children,
  label,
  onClick,
  disabled,
  destructive,
}: {
  children: React.ReactNode
  label: string
  onClick: () => void | Promise<void>
  disabled?: boolean
  destructive?: boolean
}): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => { void onClick() }}
          disabled={disabled}
          aria-label={label}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40',
            destructive ? 'bg-destructive text-destructive-foreground hover:bg-destructive/90' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  )
}
