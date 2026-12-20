import * as React from 'react'
import { toast } from 'sonner'
import {
  Loader2,
  Pause,
  Play,
  PlayCircle,
  RotateCcw,
  RotateCw,
} from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Slider } from '@/components/ui/slider'
import {
  formatPlaybackTime,
  getNextPlaybackRate,
  resolveSeekTime,
} from '@/lib/meeting-audio-player'

const SEEK_STEP_SECONDS = 10

interface MeetingAudioPlayerProps {
  meetingId: string
  durationMs: number
  onTimeChange?: (seconds: number) => void
}

export interface MeetingAudioPlayerHandle {
  seekTo: (seconds: number) => void
}

export const MeetingAudioPlayer = React.forwardRef<MeetingAudioPlayerHandle, MeetingAudioPlayerProps>(function MeetingAudioPlayer({
  meetingId,
  durationMs,
  onTimeChange,
}, forwardedRef): React.ReactElement {
  const audioRef = React.useRef<HTMLAudioElement | null>(null)
  const [sourceUrl, setSourceUrl] = React.useState('')
  const [currentTime, setCurrentTime] = React.useState(0)
  const [duration, setDuration] = React.useState(Math.max(0, durationMs / 1_000))
  const [playbackRate, setPlaybackRate] = React.useState(1)
  const [isPlaying, setIsPlaying] = React.useState(false)
  const [isBuffering, setIsBuffering] = React.useState(false)
  const [errorMessage, setErrorMessage] = React.useState('')
  const [loadAttempt, setLoadAttempt] = React.useState(0)
  const onTimeChangeRef = React.useRef(onTimeChange)

  React.useEffect(() => {
    onTimeChangeRef.current = onTimeChange
  }, [onTimeChange])

  const reportTimeChange = React.useCallback((seconds: number): void => {
    onTimeChangeRef.current?.(seconds)
  }, [])

  React.useEffect(() => {
    let cancelled = false
    setSourceUrl('')
    setCurrentTime(0)
    reportTimeChange(0)
    setDuration(Math.max(0, durationMs / 1_000))
    setIsPlaying(false)
    setIsBuffering(true)
    setErrorMessage('')

    window.electronAPI.getMeetingRecordingSource({ meetingId })
      .then((source) => {
        if (!cancelled) setSourceUrl(source.url)
      })
      .catch((error) => {
        if (cancelled) return
        setIsBuffering(false)
        setErrorMessage(error instanceof Error ? error.message : '无法加载录音')
      })

    return () => {
      cancelled = true
      audioRef.current?.pause()
    }
  }, [durationMs, loadAttempt, meetingId, reportTimeChange])

  const seekTo = React.useCallback((nextTime: number): void => {
    const audio = audioRef.current
    if (!audio) return
    const resolvedTime = Math.min(Math.max(nextTime, 0), Math.max(duration, 0))
    audio.currentTime = resolvedTime
    setCurrentTime(resolvedTime)
    reportTimeChange(resolvedTime)
  }, [duration, reportTimeChange])

  React.useImperativeHandle(forwardedRef, () => ({ seekTo }), [seekTo])

  const togglePlayback = async (): Promise<void> => {
    const audio = audioRef.current
    if (!audio) return
    if (!audio.paused) {
      audio.pause()
      return
    }
    if (audio.ended || (duration > 0 && audio.currentTime >= duration)) seekTo(0)
    try {
      await audio.play()
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法播放录音'
      setErrorMessage(message)
      toast.error(message)
    }
  }

  const seekBy = (delta: number): void => {
    const audio = audioRef.current
    if (!audio) return
    seekTo(resolveSeekTime(audio.currentTime, delta, duration))
  }

  const changePlaybackRate = (): void => {
    const nextRate = getNextPlaybackRate(playbackRate)
    if (audioRef.current) audioRef.current.playbackRate = nextRate
    setPlaybackRate(nextRate)
  }

  const retryLoading = (): void => setLoadAttempt((attempt) => attempt + 1)
  const canControl = Boolean(sourceUrl) && !errorMessage && duration > 0

  return (
    <section
      aria-label="录音回放"
      className="mx-5 mb-3 shrink-0 rounded-xl bg-card/80 px-4 py-3 shadow-[0_8px_24px_-22px_rgba(0,0,0,0.55)] max-[1160px]:mx-4"
    >
      {sourceUrl && (
        <audio
          ref={audioRef}
          src={sourceUrl}
          preload="metadata"
          onLoadedMetadata={(event) => {
            const loadedDuration = event.currentTarget.duration
            if (Number.isFinite(loadedDuration)) setDuration(loadedDuration)
            setIsBuffering(false)
          }}
          onDurationChange={(event) => {
            const loadedDuration = event.currentTarget.duration
            if (Number.isFinite(loadedDuration)) setDuration(loadedDuration)
          }}
          onTimeUpdate={(event) => {
            setCurrentTime(event.currentTarget.currentTime)
            reportTimeChange(event.currentTarget.currentTime)
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
          onWaiting={() => setIsBuffering(true)}
          onCanPlay={() => setIsBuffering(false)}
          onError={() => {
            setIsBuffering(false)
            setIsPlaying(false)
            setErrorMessage('录音加载失败，请重试或另存录音')
          }}
        />
      )}

      <div className="flex items-center gap-3 max-[760px]:flex-wrap">
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="icon"
            disabled={!canControl}
            onClick={() => { void togglePlayback() }}
            aria-label={isPlaying ? '暂停录音' : '播放录音'}
            title={isPlaying ? '暂停' : '播放'}
          >
            {isBuffering ? <Loader2 className="animate-spin" size={17} /> : isPlaying ? <Pause size={17} /> : <Play size={17} />}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canControl}
            onClick={() => seekBy(-SEEK_STEP_SECONDS)}
            aria-label="快退 10 秒"
            title="快退 10 秒"
          >
            <RotateCcw size={18} />
            <span className="text-[11px]">后退 10 秒</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canControl}
            onClick={() => seekBy(SEEK_STEP_SECONDS)}
            aria-label="快进 10 秒"
            title="快进 10 秒"
          >
            <RotateCw size={18} />
            <span className="text-[11px]">前进 10 秒</span>
          </Button>
        </div>

        <div className="min-w-40 flex-1 max-[760px]:order-3 max-[760px]:w-full">
          <div className="mb-1.5 flex items-center justify-between gap-3 text-[11px] tabular-nums text-muted-foreground">
            <span className="font-medium text-foreground/80">录音回放</span>
            <span>{formatPlaybackTime(currentTime)} / {formatPlaybackTime(duration)}</span>
          </div>
          <Slider
            value={[Math.min(currentTime, duration)]}
            min={0}
            max={Math.max(duration, 1)}
            step={0.1}
            disabled={!canControl}
            onValueChange={(values) => seekTo(values[0] ?? 0)}
            aria-label="录音播放进度"
          />
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canControl}
            onClick={changePlaybackRate}
            aria-label={`播放速度 ${playbackRate} 倍`}
            title="切换播放速度"
            className="w-12 px-2 tabular-nums"
          >
            {playbackRate}×
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => window.electronAPI.openMeetingRecording({ meetingId })}
            aria-label="另存录音"
            title="另存录音"
          >
            <PlayCircle size={15} />
            另存录音
          </Button>
        </div>
      </div>

      {errorMessage && (
        <div className="mt-2 flex items-center justify-between gap-3 text-xs text-destructive" role="status">
          <span>{errorMessage}</span>
          <Button type="button" variant="ghost" size="sm" onClick={retryLoading}>重新加载</Button>
        </div>
      )}
    </section>
  )
})

MeetingAudioPlayer.displayName = 'MeetingAudioPlayer'
