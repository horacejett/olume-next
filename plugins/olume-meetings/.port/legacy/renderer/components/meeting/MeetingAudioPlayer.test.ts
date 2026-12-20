import { describe, expect, test } from 'bun:test'
import {
  formatPlaybackTime,
  getNextPlaybackRate,
  resolveSeekTime,
} from '@/lib/meeting-audio-player'

describe('Given 会议录音播放器', () => {
  test('When 显示播放时间 Then 短录音和长录音使用易读格式', () => {
    expect(formatPlaybackTime(0)).toBe('00:00')
    expect(formatPlaybackTime(125)).toBe('02:05')
    expect(formatPlaybackTime(3_665)).toBe('1:01:05')
  })

  test('When 快退、快进或拖动进度 Then 播放位置不会超出录音范围', () => {
    expect(resolveSeekTime(5, -10, 120)).toBe(0)
    expect(resolveSeekTime(115, 10, 120)).toBe(120)
    expect(resolveSeekTime(45, 10, 120)).toBe(55)
  })

  test('When 切换播放速度 Then 在常用速度之间循环', () => {
    expect(getNextPlaybackRate(1)).toBe(1.25)
    expect(getNextPlaybackRate(1.25)).toBe(1.5)
    expect(getNextPlaybackRate(1.5)).toBe(2)
    expect(getNextPlaybackRate(2)).toBe(1)
  })
})
