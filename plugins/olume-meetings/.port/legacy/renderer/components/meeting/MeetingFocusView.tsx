import * as React from 'react'
import { useAtomValue } from 'jotai'
import { AlertCircle, Check, Loader2, Mic, Pause, Play, Square, Upload, VoiceOne } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { meetingRuntimeAtom } from '@/atoms/meeting-atoms'
import { formatMeetingTimestamp } from '@/lib/meeting-transcript'
import { useMeetingRuntime } from './MeetingRuntimeProvider'

interface MeetingFocusViewProps {
  onImportAudio?: () => void
  initialTitle?: string
}

export function MeetingFocusView({ onImportAudio, initialTitle }: MeetingFocusViewProps): React.ReactElement {
  const runtime = useAtomValue(meetingRuntimeAtom)
  const { pauseMeeting, resumeMeeting, startMeeting, stopMeeting } = useMeetingRuntime()
  const [title, setTitle] = React.useState(initialTitle ?? '')
  const active = runtime.status === 'preparing'
    || runtime.status === 'recording'
    || runtime.status === 'paused'
    || runtime.status === 'stopping'

  if (!active) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 py-10">
        <section className="w-full max-w-xl rounded-3xl bg-card/85 p-8 text-center shadow-[0_20px_60px_-35px_rgba(0,0,0,0.35)]">
          <div className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
            <Mic size={28} />
          </div>
          <h2 className="mt-5 text-2xl font-semibold tracking-tight">开始一场会议</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">
                      {onImportAudio
              ? '在本机浏览器中使用麦克风。录音保存在本机，转写和总结按会议设置处理。'
              : '点击开始录音并允许浏览器使用麦克风。请保持此页打开，可返回会议插件继续操作。'}
          </p>
          <div className="mx-auto mt-6 max-w-sm">
            <Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="会议名称（可选）"
              className="h-11 rounded-xl bg-background/80 text-center"
              maxLength={120}
            />
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              size="lg"
              onClick={() => startMeeting(title)}
              className="h-11 rounded-full bg-destructive px-7 text-destructive-foreground hover:bg-destructive/90"
            >
              <Mic size={18} />
              {onImportAudio ? '打开录音页' : '开始录音'}
            </Button>
            {onImportAudio && <Button type="button" variant="outline" size="lg" onClick={onImportAudio} className="h-11 rounded-full px-6">
              <Upload size={17} />
              上传录音
            </Button>}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{onImportAudio ? '也可以将录音文件拖入会议页面。' : '请在取得参会人同意后开始录音。'}</p>
          {runtime.errorMessage && (
            <div className="mt-5 flex items-start gap-2 rounded-xl bg-destructive/8 px-4 py-3 text-left text-sm text-destructive">
              <AlertCircle className="mt-0.5 shrink-0" size={16} />
              <span>{runtime.errorMessage}</span>
            </div>
          )}
        </section>
      </div>
    )
  }

  const isPaused = runtime.status === 'paused'
  const isBusy = runtime.status === 'preparing' || runtime.status === 'stopping'

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="mx-auto flex w-full max-w-4xl items-center justify-between px-8 pb-3 pt-5">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-semibold tracking-tight">
            {runtime.meeting?.title ?? '正在准备会议'}
          </h2>
          <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="relative flex size-2">
              {!isPaused && <span className="absolute inline-flex size-full animate-ping rounded-full bg-destructive/50" />}
              <span className="relative inline-flex size-2 rounded-full bg-destructive" />
            </span>
            {runtime.status === 'preparing'
              ? '正在连接麦克风'
              : runtime.status === 'stopping'
                ? '正在保存录音'
                : isPaused ? '录音已暂停' : '正在录音'}
            <span className="tabular-nums">{formatMeetingTimestamp(runtime.elapsedMs)}</span>
          </div>
        </div>
        <div
          className="flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary transition-transform"
          style={{ transform: `scale(${1 + runtime.volume * 0.12})`, opacity: 0.55 + runtime.volume * 0.45 }}
          aria-hidden="true"
        >
          <VoiceOne size={20} />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-24">
        <div className="w-full max-w-2xl rounded-3xl bg-card/70 px-8 py-10 text-center shadow-[0_18px_58px_-38px_rgba(0,0,0,0.42)]">
          <div className="mx-auto flex size-24 items-center justify-center rounded-full bg-destructive/8">
            <div
              className="flex size-16 items-center justify-center rounded-full bg-destructive text-destructive-foreground shadow-lg shadow-destructive/20 transition-transform"
              style={{ transform: `scale(${1 + runtime.volume * 0.1})` }}
            >
              {isPaused ? <Pause size={26} /> : <VoiceOne size={28} />}
            </div>
          </div>
          <p className="mt-6 text-3xl font-semibold tabular-nums tracking-tight">
            {formatMeetingTimestamp(runtime.elapsedMs)}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {isPaused ? '继续后，录音会保存在同一场会议中。' : '录音正在保存到本地。'}
          </p>
          <div className="mx-auto mt-7 grid max-w-lg gap-2 text-left sm:grid-cols-2">
            <div className="flex items-start gap-2 rounded-2xl bg-background/65 px-4 py-3 text-xs leading-5 text-muted-foreground">
              <Check className="mt-0.5 shrink-0 text-primary" size={15} />
              <span><strong className="font-medium text-foreground">切换页面继续录音</strong><br />浏览器录音页需保持打开，可以切换到其他应用。</span>
            </div>
            <div className="flex items-start gap-2 rounded-2xl bg-background/65 px-4 py-3 text-xs leading-5 text-muted-foreground">
              <Check className="mt-0.5 shrink-0 text-primary" size={15} />
              <span><strong className="font-medium text-foreground">会议结束后处理</strong><br />在插件中查看录音。启用自动转写后，音频会发送至所选服务。</span>
            </div>
          </div>
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-5 flex justify-center px-5">
        <div className="pointer-events-auto flex items-center gap-2 rounded-full bg-background/95 p-2 shadow-[0_14px_45px_-16px_rgba(0,0,0,0.45)] ring-1 ring-border/45 backdrop-blur-xl">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isBusy}
            onClick={isPaused ? resumeMeeting : pauseMeeting}
            className="h-10 rounded-full px-4"
            aria-label={isPaused ? '继续录音' : '暂停录音'}
          >
            {isPaused ? <Play size={17} /> : <Pause size={17} />}
            {isPaused ? '继续' : '暂停'}
          </Button>
          <div className="min-w-20 px-2 text-center text-sm font-medium tabular-nums">
            {isBusy ? <Loader2 className="mx-auto animate-spin" size={17} /> : formatMeetingTimestamp(runtime.elapsedMs)}
          </div>
          <Button
            type="button"
            size="sm"
            disabled={isBusy}
            onClick={stopMeeting}
            className="h-10 rounded-full bg-destructive px-4 text-destructive-foreground hover:bg-destructive/90"
            aria-label="停止并保存录音"
          >
            <Square size={15} />
            结束录音
          </Button>
        </div>
      </div>
    </div>
  )
}
