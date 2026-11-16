// DMG 安装窗口背景生成器(background.pdf 的唯一来源,改视觉先改这里再重新生成)。
//
// 再生成:在本目录(apps/desktop/resources/dmg)下执行
//   swift render-background.swift
// 直接产出 background.pdf,无需任何后处理。
//
// Finder 按左上角裁切 PDF，Retina 仍以屏幕分辨率绘制。
// 扩出的画布边缘渐隐到白色，衔接用户拉大后的 Finder 窗口。
// 窗口尺寸和图标行中心与 scripts/ci/lib.mjs 的 createMacDMG 一致。
import AppKit

let W: CGFloat = 900, H: CGFloat = 610   // 画布 = PDF 页面(pt)
let DW: CGFloat = 560, DH: CGFloat = 330 // 默认窗口尺寸
let iconRowY: CGFloat = 192

let wordmarkPath = "../../src/renderer/assets/splash/wordmark-light.png"
guard let wordmark = NSImage(contentsOfFile: wordmarkPath),
      wordmark.size.width > 0, wordmark.size.height > 0 else {
    fatalError("无法读取字标 \(wordmarkPath)。请在 apps/desktop/resources/dmg 目录下运行。")
}

let url = URL(fileURLWithPath: "background.pdf") as CFURL
var mediaBox = CGRect(x: 0, y: 0, width: W, height: H)
let cg = CGContext(url, mediaBox: &mediaBox, nil)!
cg.beginPDFPage(nil)
let ns = NSGraphicsContext(cgContext: cg, flipped: false)
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = ns
ns.imageInterpolation = .high

let surface = NSColor(calibratedWhite: 0.952, alpha: 1)
surface.setFill()
NSRect(x: 0, y: H - DH, width: W, height: DH).fill()
// 底部延伸带(y>460 才可见):渐隐到白,接 Finder 窗口白底
NSGradient(
    starting: surface,
    ending: NSColor.white
)!.draw(in: NSRect(x: 0, y: 0, width: W, height: H - DH), angle: -90)
// 右侧白色渐隐罩从默认窗口边缘之外开始。
NSGradient(
    starting: NSColor(calibratedWhite: 1, alpha: 0),
    ending: NSColor(calibratedWhite: 1, alpha: 1)
)!.draw(in: NSRect(x: DW, y: 0, width: W - DW, height: H), angle: 0)

// 从顶部量的 rect → AppKit 坐标(画布顶 = 窗口顶)
func rectTop(_ x: CGFloat, _ topY: CGFloat, _ w: CGFloat, _ h: CGFloat) -> NSRect {
    NSRect(x: x, y: H - topY - h, width: w, height: h)
}

// 应用图标由 Finder 绘制；上方仅保留真实比例的字标。
let wordmarkWidth: CGFloat = 116
let wordmarkHeight = wordmarkWidth * wordmark.size.height / wordmark.size.width
wordmark.draw(in: rectTop((DW - wordmarkWidth) / 2, 54, wordmarkWidth, wordmarkHeight))

let centerX = DW / 2
let ay = H - iconRowY
let arrow = NSBezierPath()
arrow.lineWidth = 3
arrow.lineCapStyle = .round
arrow.lineJoinStyle = .round
arrow.move(to: NSPoint(x: centerX - 22, y: ay))
arrow.line(to: NSPoint(x: centerX + 22, y: ay))
arrow.move(to: NSPoint(x: centerX + 12, y: ay + 9))
arrow.line(to: NSPoint(x: centerX + 22, y: ay))
arrow.line(to: NSPoint(x: centerX + 12, y: ay - 9))
NSColor(calibratedWhite: 0.50, alpha: 1).setStroke()
arrow.stroke()

NSGraphicsContext.restoreGraphicsState()
cg.endPDFPage()
cg.closePDF()
print("wrote background.pdf")
