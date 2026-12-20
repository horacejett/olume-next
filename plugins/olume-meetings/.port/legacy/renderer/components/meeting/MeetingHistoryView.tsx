import * as React from 'react'
import { useAtomValue } from 'jotai'
import { Clock, FileText, Search, VoiceOne } from '@/lib/icons'
import { Input } from '@/components/ui/input'
import { meetingsAtom } from '@/atoms/meeting-atoms'
import { formatMeetingTimestamp } from '@/lib/meeting-transcript'
import { useMeetingRuntime } from './MeetingRuntimeProvider'

function formatMeetingDate(timestamp: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

export function MeetingHistoryView(): React.ReactElement {
  const meetings = useAtomValue(meetingsAtom)
  const { openMeeting } = useMeetingRuntime()
  const [query, setQuery] = React.useState('')
  const filtered = meetings.filter((meeting) => meeting.title.toLowerCase().includes(query.trim().toLowerCase()))

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-10 pt-6">
      <div className="mx-auto w-full max-w-5xl">
        <div className="relative max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={15} />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索会议"
            className="h-10 rounded-xl bg-card pl-9 shadow-sm"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="mt-20 flex flex-col items-center text-center text-muted-foreground">
            <div className="flex size-14 items-center justify-center rounded-2xl bg-muted">
              <VoiceOne size={24} />
            </div>
            <p className="mt-4 text-sm">{query ? '没有匹配的会议' : '还没有历史会议'}</p>
          </div>
        ) : (
          <div className="mt-5 grid gap-3">
            {filtered.map((meeting) => (
              <button
                key={meeting.id}
                type="button"
                onClick={() => openMeeting(meeting.id).catch(window.meetingAPI.reportError)}
                className="group flex w-full items-center gap-4 rounded-2xl bg-card/80 px-5 py-4 text-left shadow-[0_7px_25px_-22px_rgba(0,0,0,0.5)] transition hover:-translate-y-0.5 hover:bg-card hover:shadow-[0_14px_32px_-22px_rgba(0,0,0,0.45)]"
              >
                <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <FileText size={18} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{meeting.title}</span>
                  <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    <span>{formatMeetingDate(meeting.startedAt)}</span>
                    <span className="inline-flex items-center gap-1"><Clock size={12} />{formatMeetingTimestamp(meeting.durationMs)}</span>
                    <span>{meeting.recordingFileName || "仅文字归档"}</span>
                  </span>
                </span>
                <span className="rounded-full bg-muted px-2.5 py-1 text-[11px] text-muted-foreground">
                  {meeting.summaryStatus === 'completed'
                    ? '已有总结'
                    : meeting.summaryStatus === 'processing'
                      ? '正在生成总结'
                    : meeting.summaryStatus === 'error'
                      ? '总结失败'
                    : meeting.transcriptStatus === 'completed'
                      ? '已转写'
                      : meeting.transcriptStatus === 'error'
                        ? '转写失败'
                        : meeting.transcriptStatus === 'processing' ? '正在转写' : '待转写'}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
