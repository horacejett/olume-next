import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MeetingImportDropOverlay } from './MeetingImportDropOverlay'

describe('会议录音拖放提示', () => {
  test('Given 没有文件进入会议页面，When 渲染覆盖层，Then 不遮挡工作台', () => {
    expect(renderToStaticMarkup(<MeetingImportDropOverlay visible={false} />)).toBe('')
  })

  test('Given 文件拖入会议页面，When 渲染覆盖层，Then 明确告知导入和后台处理', () => {
    const markup = renderToStaticMarkup(<MeetingImportDropOverlay visible />)
    expect(markup).toContain('松开以导入录音')
    expect(markup).toContain('后台进行')
    expect(markup).toContain('role="status"')
  })
})
