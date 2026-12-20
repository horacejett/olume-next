import { atom } from 'jotai'
import type { MeetingListItem, MeetingRecord } from '../../types'

export type MeetingPage = 'live' | 'history' | 'detail'
export type MeetingRuntimeStatus = 'idle' | 'preparing' | 'recording' | 'paused' | 'stopping' | 'error'

export interface MeetingRuntimeState {
  meeting: MeetingRecord | null
  status: MeetingRuntimeStatus
  elapsedMs: number
  volume: number
  errorMessage?: string
}

export const meetingsAtom = atom<MeetingListItem[]>([])
export const meetingPageAtom = atom<MeetingPage>('live')
export const selectedMeetingIdAtom = atom<string | null>(null)
export const selectedMeetingAtom = atom<MeetingRecord | null>(null)
export const meetingCapsulePositionAtom = atom({ x: -1, y: 72 })

export const meetingRuntimeAtom = atom<MeetingRuntimeState>({
  meeting: null,
  status: 'idle',
  elapsedMs: 0,
  volume: 0,
})

export const meetingRecordingActiveAtom = atom((get) => {
  const status = get(meetingRuntimeAtom).status
  return status === 'preparing'
    || status === 'recording'
    || status === 'paused'
    || status === 'stopping'
})
