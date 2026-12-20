import { Upload } from '@/lib/icons'

/** 改编自 Meetily `ImportDropOverlay.tsx`（MIT）：仅在会议工作区拖入文件时显示。 */
export function MeetingImportDropOverlay({ visible }: { visible: boolean }): React.ReactElement | null {
  if (!visible) return null

  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center bg-background/90 p-6" role="status">
      <div className="flex min-h-48 w-full max-w-lg flex-col items-center justify-center rounded-2xl border-2 border-dashed border-primary/65 bg-card px-8 text-center shadow-sm">
        <Upload className="mb-4 text-primary" size={34} />
        <p className="text-base font-semibold">松开以导入录音</p>
        <p className="mt-2 text-sm text-muted-foreground">录音保存在本机。启用自动处理后，转写和总结会在后台进行。</p>
      </div>
    </div>
  )
}
