import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// 适配 Freefall Brain._inspect。保留原图左上角坐标系，拼接到同一份宿主图片附件。
enum VisionZoom {
    static func compose(_ jpeg: String, region: [Int]?) throws -> String {
        guard let region else { return jpeg }
        guard region.count == 4, region.allSatisfy({ (0...4096).contains($0) }),
              let bytes = Data(base64Encoded: jpeg),
              let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil),
              let crop = image.cropping(to: CGRect(x: region[0], y: region[1], width: region[2], height: region[3])),
              crop.width > 0, crop.height > 0 else { throw FreefallFailure.unavailable }
        let scale = min(4, 640 / CGFloat(max(crop.width, crop.height)))
        let w = max(1, Int(CGFloat(crop.width) * scale)), h = max(1, Int(CGFloat(crop.height) * scale))
        let width = image.width + w + 8, height = max(h, image.height)
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw FreefallFailure.unavailable }
        context.draw(image, in: CGRect(x: 0, y: height - image.height, width: image.width, height: image.height))
        context.draw(crop, in: CGRect(x: image.width + 8, y: height - h, width: w, height: h))
        guard let combined = context.makeImage() else { throw FreefallFailure.unavailable }
        for quality in [0.8, 0.62, 0.4] {
            let data = NSMutableData()
            guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
            else { throw FreefallFailure.unavailable }
            CGImageDestinationAddImage(dest, combined, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
            if CGImageDestinationFinalize(dest), data.length <= 512 * 1024 { return (data as Data).base64EncodedString() }
        }
        throw PilotError("局部放大图过大，请缩小窗口。")
    }
}
