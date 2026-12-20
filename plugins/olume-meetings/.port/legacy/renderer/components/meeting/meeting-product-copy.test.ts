import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'

const USER_FACING_FILES = [
  'MeetingAudioPlayer.tsx',
  'MeetingCapsule.tsx',
  'MeetingDetailView.tsx',
  'MeetingFocusView.tsx',
  'MeetingHistoryView.tsx',
  'MeetingImportDialog.tsx',
  'MeetingImportDropOverlay.tsx',
  'MeetingRuntimeProvider.tsx',
  'MeetingTranscriptList.tsx',
  'MeetingView.tsx',
  '../settings/MeetingSettings.tsx',
  '../settings/meeting-settings/MeetingSettingsSections.tsx',
  '../../../../../settings-form.js',
]

const DEVELOPMENT_LANGUAGE = [
  '首版',
  '暂不显示',
  '实际不能工作',
  '尚未达到',
  '适配器',
  '虚假的',
  '落盘',
]

describe('会议产品文案', () => {
  test('Given 用户可见界面，When 检查文案，Then 不暴露研发过程和内部实现措辞', async () => {
    const sources = await Promise.all(USER_FACING_FILES.map((file) => (
      Bun.file(join(import.meta.dir, file)).text()
    )))
    const combined = sources.join('\n')

    for (const phrase of DEVELOPMENT_LANGUAGE) {
      expect(combined).not.toContain(phrase)
    }
  })

  test('Given 会议操作按钮，When 用户扫视界面，Then 低频和关键动作提供可见文字', async () => {
    const [view, detail, focus, player] = await Promise.all([
      Bun.file(join(import.meta.dir, 'MeetingView.tsx')).text(),
      Bun.file(join(import.meta.dir, 'MeetingDetailView.tsx')).text(),
      Bun.file(join(import.meta.dir, 'MeetingFocusView.tsx')).text(),
      Bun.file(join(import.meta.dir, 'MeetingAudioPlayer.tsx')).text(),
    ])

    expect(view).toContain('设置')
    expect(detail).toContain('复制总结')
    expect(detail).toContain('删除')
    expect(focus).toContain('结束录音')
    expect(player).toContain('另存录音')
    expect(player).toContain('RotateCcw')
    expect(player).toContain('RotateCw')
  })

  test('Given 用户填写总结要求，When 查看会议详情，Then 偏好区和纪要顶部都可生成', async () => {
    const detail = await Bun.file(join(import.meta.dir, 'MeetingDetailView.tsx')).text()

    expect(detail.match(/<SummaryGenerateButton/g)).toHaveLength(2)
    expect(detail).toContain('总结要求（可选）')
  })
})
