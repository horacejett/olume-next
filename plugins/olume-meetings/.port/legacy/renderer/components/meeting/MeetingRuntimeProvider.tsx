import { APP_NAME } from '@/lib/app-brand'
import * as React from 'react'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { toast } from 'sonner'
import type { MeetingSettings } from '../../../types'
import {
  meetingPageAtom,
  meetingRuntimeAtom,
  meetingsAtom,
  selectedMeetingAtom,
  selectedMeetingIdAtom,
} from '@/atoms/meeting-atoms'
import type { MeetingRuntimeState } from '@/atoms/meeting-atoms'
import { CHUNK_BYTES, concatAudioBuffers, floatTo16BitPcm, splitChunk } from '@/lib/audio-pcm'
import { getMeetingAudioConstraints } from '@/lib/meeting-audio-constraints'

interface MeetingRuntimeActions {
  startMeeting: (title?: string) => Promise<void>
  pauseMeeting: () => Promise<void>
  resumeMeeting: () => Promise<void>
  stopMeeting: () => Promise<void>
  refreshMeetings: () => Promise<void>
  openMeeting: (meetingId: string) => Promise<void>
  showLiveMeeting: () => void
}

const MeetingRuntimeContext = React.createContext<MeetingRuntimeActions | null>(null)

export function useMeetingRuntime(): MeetingRuntimeActions {
  const context = React.useContext(MeetingRuntimeContext)
  if (!context) throw new Error('useMeetingRuntime 必须在 MeetingRuntimeProvider 内使用')
  return context
}

async function requestMicrophone(settings: MeetingSettings): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境不支持麦克风采集')
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: getMeetingAudioConstraints(settings.recording),
    })
  } catch (error) {
    if (error instanceof DOMException && (error.name === 'OverconstrainedError' || error.name === 'ConstraintNotSatisfiedError')) {
      return navigator.mediaDevices.getUserMedia({
        audio: getMeetingAudioConstraints({
          ...settings.recording,
          microphoneDeviceId: 'default',
        }),
      })
    }
    throw error
  }
}

function peakVolume(samples: Float32Array): number {
  let peak = 0
  for (let index = 0; index < samples.length; index += 1) {
    peak = Math.max(peak, Math.abs(samples[index] ?? 0))
  }
  return Math.min(1, peak * 4)
}

export function MeetingRuntimeProvider({ children }: { children: React.ReactNode }): React.ReactElement {
  const [runtime, setRuntime] = useAtom(meetingRuntimeAtom)
  const setMeetings = useSetAtom(meetingsAtom)
  const setMeetingPage = useSetAtom(meetingPageAtom)
  const setSelectedMeetingId = useSetAtom(selectedMeetingIdAtom)
  const selectedMeetingId = useAtomValue(selectedMeetingIdAtom)
  const setSelectedMeeting = useSetAtom(selectedMeetingAtom)

  const runtimeRef = React.useRef(runtime)
  const streamRef = React.useRef<MediaStream | null>(null)
  const audioContextRef = React.useRef<AudioContext | null>(null)
  const sourceRef = React.useRef<MediaStreamAudioSourceNode | null>(null)
  const processorRef = React.useRef<ScriptProcessorNode | null>(null)
  const pendingAudioRef = React.useRef<ArrayBuffer[]>([])
  const audioWriteQueueRef = React.useRef<Promise<void>>(Promise.resolve())
  const stoppedRef = React.useRef(false)
  const startedAtRef = React.useRef(0)
  const pausedAtRef = React.useRef<number | null>(null)
  const pausedDurationRef = React.useRef(0)

  const commitRuntime = React.useCallback((next: MeetingRuntimeState): void => {
    runtimeRef.current = next
    setRuntime(next)
  }, [setRuntime])

  const updateRuntime = React.useCallback((
    updater: (current: MeetingRuntimeState) => MeetingRuntimeState,
  ): void => {
    commitRuntime(updater(runtimeRef.current))
  }, [commitRuntime])

  React.useEffect(() => {
    runtimeRef.current = runtime
  }, [runtime])

  const refreshMeetings = React.useCallback(async (): Promise<void> => {
    setMeetings(await window.electronAPI.listMeetings())
  }, [setMeetings])

  React.useEffect(() => {
    refreshMeetings().catch((error) => {
      toast.error(error instanceof Error ? error.message : '加载历史会议失败')
    })
  }, [refreshMeetings])

  React.useEffect(() => window.electronAPI.onMeetingChanged((meetingId) => {
    void refreshMeetings().catch((error) => console.error('[会议] 刷新后台任务状态失败:', error))
    if (selectedMeetingId !== meetingId) return
    void window.electronAPI.getMeeting(meetingId)
      .then((meeting) => setSelectedMeeting(meeting ?? null))
      .catch((error) => console.error('[会议] 刷新会议详情失败:', error))
  }), [refreshMeetings, selectedMeetingId, setSelectedMeeting])

  React.useEffect(() => {
    if (window.meetingAPI.openRecorder) return
    const timer = window.setInterval(() => {
      const current = runtimeRef.current
      if (current.status !== 'recording') return
      const elapsedMs = Date.now() - startedAtRef.current - pausedDurationRef.current
      updateRuntime((state) => ({ ...state, elapsedMs: Math.max(0, elapsedMs) }))
    }, 500)
    return () => window.clearInterval(timer)
  }, [updateRuntime])

  const cleanupAudio = React.useCallback((): void => {
    processorRef.current?.disconnect()
    processorRef.current = null
    sourceRef.current?.disconnect()
    sourceRef.current = null
    audioContextRef.current?.close().catch(() => {})
    audioContextRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    updateRuntime((state) => ({ ...state, volume: 0 }))
  }, [updateRuntime])

  const enqueueAudioChunk = React.useCallback((meetingId: string, chunk: ArrayBuffer): void => {
    audioWriteQueueRef.current = audioWriteQueueRef.current
      .then(() => window.electronAPI.sendMeetingAudio({ meetingId, data: chunk }))
      .catch((error) => {
        console.error('[会议] 写入音频分片失败:', error)
        updateRuntime((state) => ({ ...state, errorMessage: '录音写入失败，请尽快停止会议并检查磁盘空间' }))
      })
  }, [updateRuntime])

  const flushPendingAudio = React.useCallback((): void => {
    const meetingId = runtimeRef.current.meeting?.id
    if (!meetingId || pendingAudioRef.current.length === 0) return
    const pending = concatAudioBuffers(pendingAudioRef.current)
    pendingAudioRef.current = []
    if (pending.byteLength > 0) enqueueAudioChunk(meetingId, pending)
  }, [enqueueAudioChunk])

  const startAudioProcessor = React.useCallback(async (stream: MediaStream, meetingId: string): Promise<void> => {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext
    if (!AudioContextConstructor) throw new Error('当前环境不支持音频处理')
    const audioContext = new AudioContextConstructor()
    const source = audioContext.createMediaStreamSource(stream)
    const processor = audioContext.createScriptProcessor(4096, 1, 1)

    streamRef.current = stream
    audioContextRef.current = audioContext
    sourceRef.current = source
    processorRef.current = processor
    pendingAudioRef.current = []

    processor.onaudioprocess = (event) => {
      const current = runtimeRef.current
      if (stoppedRef.current || current.status !== 'recording' || current.meeting?.id !== meetingId) return
      const input = event.inputBuffer.getChannelData(0)
      updateRuntime((state) => ({ ...state, volume: peakVolume(input) }))
      pendingAudioRef.current.push(floatTo16BitPcm(input, audioContext.sampleRate))
      let merged = concatAudioBuffers(pendingAudioRef.current)
      pendingAudioRef.current = []
      while (merged.byteLength >= CHUNK_BYTES) {
        const { chunk, rest } = splitChunk(merged, CHUNK_BYTES)
        if (!chunk) break
        enqueueAudioChunk(meetingId, chunk)
        merged = rest
      }
      if (merged.byteLength > 0) pendingAudioRef.current.push(merged)
    }

    source.connect(processor)
    processor.connect(audioContext.destination)
    if (audioContext.state === 'suspended' || audioContext.state === 'interrupted') {
      await audioContext.resume()
    }
  }, [enqueueAudioChunk, updateRuntime])

  const startMeeting = React.useCallback(async (title?: string): Promise<void> => {
    if (window.meetingAPI.openRecorder) return window.meetingAPI.openRecorder(title)
    if (runtimeRef.current.status !== 'idle' && runtimeRef.current.status !== 'error') return
    commitRuntime({ meeting: null, status: 'preparing', elapsedMs: 0, volume: 0 })
    stoppedRef.current = false
    let createdMeetingId: string | undefined
    try {
      const [settings, permission] = await Promise.all([
        window.electronAPI.getMeetingSettings(),
        window.electronAPI.checkMicrophonePermission(),
      ])
      if (permission.status === 'denied') {
        throw new Error(`麦克风权限已关闭，请在系统设置中允许 ${APP_NAME} 使用麦克风`)
      }
      if (permission.status === 'not-determined') {
        const requested = await window.electronAPI.requestMicrophonePermission()
        if (requested.status !== 'granted') throw new Error('开始会议前需要麦克风权限')
      }
      const stream = await requestMicrophone(settings)
      if (window.meetingAPI.disconnected?.()) {
        stream.getTracks().forEach(track => track.stop())
        throw new Error('本机录音会话已结束，请重新打开录音页。')
      }
      streamRef.current = stream
      for (const track of stream.getAudioTracks()) track.onended = () => window.meetingAPI.interrupt()
      const meeting = await window.electronAPI.createMeeting({ title })
      createdMeetingId = meeting.id
      commitRuntime({ meeting, status: 'preparing', elapsedMs: 0, volume: 0 })
      const recordingMeeting = await window.electronAPI.startMeetingRecording({ meetingId: meeting.id })
      startedAtRef.current = Date.now()
      pausedAtRef.current = null
      pausedDurationRef.current = 0
      audioWriteQueueRef.current = Promise.resolve()
      await startAudioProcessor(stream, meeting.id)
      commitRuntime({ meeting: recordingMeeting, status: 'recording', elapsedMs: 0, volume: 0 })
      setMeetingPage('live')
      await refreshMeetings()
      if (settings.general.notificationsEnabled) toast.success('录音已开始')
    } catch (error) {
      cleanupAudio()
      const message = error instanceof DOMException
        ? '无法使用麦克风，请检查浏览器及系统的录音权限和输入设备。'
        : error instanceof Error ? error.message : '启动会议失败'
      if (createdMeetingId) {
        await window.electronAPI.cancelMeetingRecording({ meetingId: createdMeetingId }).catch(console.error)
        await window.electronAPI.updateMeeting({
          meetingId: createdMeetingId,
          status: 'error',
          transcriptStatus: 'error',
          errorMessage: message,
        }).catch(console.error)
        await refreshMeetings().catch(console.error)
      }
      updateRuntime((state) => ({ ...state, status: 'error', errorMessage: message }))
      toast.error(message)
    }
  }, [cleanupAudio, commitRuntime, refreshMeetings, setMeetingPage, startAudioProcessor, updateRuntime])

  const pauseMeeting = React.useCallback(async (): Promise<void> => {
    const current = runtimeRef.current
    if (window.meetingAPI.control) return window.meetingAPI.control('pause')
    if (!current.meeting || current.status !== 'recording') return
    pausedAtRef.current = Date.now()
    const meeting = await window.electronAPI.updateMeeting({
      meetingId: current.meeting.id,
      status: 'paused',
      durationMs: current.elapsedMs,
    })
    commitRuntime({ ...current, meeting, status: 'paused', volume: 0 })
  }, [commitRuntime])

  const resumeMeeting = React.useCallback(async (): Promise<void> => {
    const current = runtimeRef.current
    if (window.meetingAPI.control) return window.meetingAPI.control('resume')
    if (!current.meeting || current.status !== 'paused') return
    if (pausedAtRef.current !== null) pausedDurationRef.current += Date.now() - pausedAtRef.current
    pausedAtRef.current = null
    const meeting = await window.electronAPI.updateMeeting({ meetingId: current.meeting.id, status: 'recording' })
    commitRuntime({ ...current, meeting, status: 'recording' })
  }, [commitRuntime])

  const stopMeeting = React.useCallback(async (): Promise<void> => {
    const current = runtimeRef.current
    if (window.meetingAPI.control) return window.meetingAPI.control('stop')
    if (!current.meeting || !['recording', 'paused'].includes(current.status)) return
    stoppedRef.current = true
    commitRuntime({ ...current, status: 'stopping', volume: 0 })
    try {
      flushPendingAudio()
      cleanupAudio()
      await audioWriteQueueRef.current
      await window.electronAPI.stopMeetingRecording({ meetingId: current.meeting.id })
      const latest = runtimeRef.current
      const completed = await window.electronAPI.completeMeeting({
        meetingId: current.meeting.id,
        durationMs: latest.elapsedMs,
      })
      commitRuntime({ meeting: completed, status: 'idle', elapsedMs: completed.durationMs, volume: 0 })
      setSelectedMeetingId(completed.id)
      setSelectedMeeting(completed)
      setMeetingPage('detail')
      await refreshMeetings()

      const settings = await window.electronAPI.getMeetingSettings()
      if (completed.transcriptStatus === 'error') {
        toast.warning(completed.errorMessage || '转写失败，录音已保留，可稍后重试')
      } else if (settings.general.notificationsEnabled) {
        toast.success('逐字稿已生成')
      }
      if (settings.summary.autoGenerate && completed.transcript.length > 0) {
        window.electronAPI.generateMeetingSummary({ meetingId: completed.id })
          .then(({ meeting }) => {
            setSelectedMeeting(meeting)
            refreshMeetings().catch(console.error)
          })
          .catch((error) => {
            const message = error instanceof Error ? error.message : '自动生成会议总结失败'
            toast.error(message)
          })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '停止会议失败'
      updateRuntime((state) => ({ ...state, status: 'error', errorMessage: message }))
      toast.error(message)
    }
  }, [cleanupAudio, commitRuntime, flushPendingAudio, refreshMeetings, setMeetingPage, setSelectedMeeting, setSelectedMeetingId, updateRuntime])

  const openMeeting = React.useCallback(async (meetingId: string): Promise<void> => {
    const meeting = await window.electronAPI.getMeeting(meetingId)
    if (!meeting) throw new Error('会议不存在')
    setSelectedMeetingId(meetingId)
    setSelectedMeeting(meeting)
    setMeetingPage('detail')
  }, [setMeetingPage, setSelectedMeeting, setSelectedMeetingId])

  const showLiveMeeting = React.useCallback((): void => {
    setSelectedMeetingId(null)
    setSelectedMeeting(null)
    setMeetingPage('live')
  }, [setMeetingPage, setSelectedMeeting, setSelectedMeetingId])

  React.useEffect(() => () => {
    processorRef.current?.disconnect()
    sourceRef.current?.disconnect()
    audioContextRef.current?.close().catch(() => {})
    streamRef.current?.getTracks().forEach((track) => track.stop())
  }, [])

  const actions = React.useMemo<MeetingRuntimeActions>(() => ({
    startMeeting,
    pauseMeeting,
    resumeMeeting,
    stopMeeting,
    refreshMeetings,
    openMeeting,
    showLiveMeeting,
  }), [openMeeting, pauseMeeting, refreshMeetings, resumeMeeting, showLiveMeeting, startMeeting, stopMeeting])

  return (
    <MeetingRuntimeContext.Provider value={actions}>
      {children}
    </MeetingRuntimeContext.Provider>
  )
}
