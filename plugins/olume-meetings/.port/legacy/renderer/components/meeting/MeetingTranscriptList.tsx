import * as React from 'react'
import { toast } from 'sonner'
import type { MeetingTranscriptSegment } from '../../../types'
import { formatMeetingTimestamp } from '@/lib/meeting-transcript'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface MeetingTranscriptListProps {
  segments: MeetingTranscriptSegment[]
  emptyMessage: string
  currentTimeMs?: number
  onSeek?: (startMs: number) => void
  onRenameSpeaker?: (speakerId: string, name: string) => Promise<void>
}

/** Meetily 风格的时间戳逐字稿：单列、低干扰、适合长时间滚动阅读。 */
export function MeetingTranscriptList({
  segments,
  emptyMessage,
  currentTimeMs,
  onSeek,
  onRenameSpeaker,
}: MeetingTranscriptListProps): React.ReactElement {
  const [editingSegmentId, setEditingSegmentId] = React.useState<string | null>(null)
  const [speakerNameDraft, setSpeakerNameDraft] = React.useState('')
  const [savingSpeaker, setSavingSpeaker] = React.useState(false)

  const saveSpeakerName = async (speakerId: string): Promise<void> => {
    if (!onRenameSpeaker || savingSpeaker) return
    setSavingSpeaker(true)
    try {
      await onRenameSpeaker(speakerId, speakerNameDraft)
      setEditingSegmentId(null)
      toast.success('说话人名称已更新')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '修改说话人名称失败')
    } finally {
      setSavingSpeaker(false)
    }
  }

  if (segments.length === 0) {
    return (
      <div className="flex h-full min-h-52 items-center justify-center px-8 text-center text-sm text-muted-foreground">
        {emptyMessage}
      </div>
    )
  }

  return (
    <div className="space-y-1 pb-28">
      {segments.map((segment, index) => {
        const endMs = segment.endMs ?? segments[index + 1]?.startMs ?? Number.POSITIVE_INFINITY
        const active = currentTimeMs !== undefined
          && currentTimeMs >= segment.startMs
          && currentTimeMs < endMs
        const timestamp = formatMeetingTimestamp(segment.startMs)
        return (
          <article
            key={segment.id}
            className={`group grid grid-cols-[56px_minmax(0,1fr)] gap-4 rounded-xl px-3 py-3 transition-colors ${active ? 'bg-primary/8' : 'hover:bg-muted/45'}`}
          >
            {onSeek ? (
              <button
                type="button"
                onClick={() => onSeek(segment.startMs)}
                className="h-fit rounded-md px-1 py-0.5 text-right text-[11px] tabular-nums text-muted-foreground/70 transition-colors hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                aria-label={`跳转到 ${timestamp}`}
              >
                <time>{timestamp}</time>
              </button>
            ) : (
              <time className="pt-0.5 text-right text-[11px] tabular-nums text-muted-foreground/70">
                {timestamp}
              </time>
            )}
            <div className="min-w-0">
              {segment.speakerName && (
                editingSegmentId === segment.id && segment.speakerId && onRenameSpeaker ? (
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <Input
                      autoFocus
                      value={speakerNameDraft}
                      onChange={(event) => setSpeakerNameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          void saveSpeakerName(segment.speakerId!)
                        }
                        if (event.key === 'Escape') setEditingSegmentId(null)
                      }}
                      aria-label="说话人名称"
                      maxLength={60}
                      className="h-8 max-w-48 text-xs"
                    />
                    <Button type="button" size="sm" className="h-8" disabled={savingSpeaker} onClick={() => { void saveSpeakerName(segment.speakerId!) }}>
                      保存名称
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className="h-8" disabled={savingSpeaker} onClick={() => setEditingSegmentId(null)}>
                      取消
                    </Button>
                  </div>
                ) : onRenameSpeaker && segment.speakerId ? (
                  <button
                    type="button"
                    className="mb-1 inline-flex items-center gap-2 rounded-md text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      setEditingSegmentId(segment.id)
                      setSpeakerNameDraft(segment.speakerName ?? '')
                    }}
                    aria-label={`修改${segment.speakerName}的名称`}
                  >
                    {segment.speakerName}
                    <span className="text-muted-foreground">改名</span>
                  </button>
                ) : (
                  <div className="mb-1 text-xs font-medium text-primary">{segment.speakerName}</div>
                )
              )}
              <p className="text-[15px] leading-7 text-foreground/88">{segment.text}</p>
              {!segment.isFinal && (
                <span className="mt-1 inline-block text-[10px] text-muted-foreground">识别中…</span>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}
