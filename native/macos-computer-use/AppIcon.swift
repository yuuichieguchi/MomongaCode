import AppKit
import CoreGraphics
import CoreText
import Foundation
import ImageIO

private struct IconGlyph {
    let row: Int
    let column: Int
    let text: String
    let color: NSColor
}

private let furColor = NSColor(srgbRed: 185.0 / 255.0, green: 133.0 / 255.0, blue: 95.0 / 255.0, alpha: 1.0)
private let faceColor = NSColor(srgbRed: 241.0 / 255.0, green: 223.0 / 255.0, blue: 196.0 / 255.0, alpha: 1.0)

private let iconGlyphs: [IconGlyph] = [
    IconGlyph(row: 0, column: 0, text: "∩", color: furColor),
    IconGlyph(row: 0, column: 4, text: "∩", color: furColor),
    IconGlyph(row: 1, column: 0, text: "(", color: furColor),
    IconGlyph(row: 1, column: 1, text: "•", color: faceColor),
    IconGlyph(row: 1, column: 2, text: "ᴥ", color: faceColor),
    IconGlyph(row: 1, column: 3, text: "•", color: faceColor),
    IconGlyph(row: 1, column: 4, text: ")", color: furColor),
]

func renderAppIconPng(size: Int) throws -> Data {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
              data: nil,
              width: size,
              height: size,
              bitsPerComponent: 8,
              bytesPerRow: 0,
              space: colorSpace,
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
          )
    else {
        throw ComputerUseHelperError.message("Failed to allocate icon graphics context (\(size)x\(size))")
    }

    let s = CGFloat(size)
    ctx.clear(CGRect(x: 0, y: 0, width: s, height: s))
    ctx.setShouldAntialias(true)
    ctx.setAllowsAntialiasing(true)
    ctx.setShouldSmoothFonts(true)

    let inset = s * (100.0 / 1024.0)
    let bodyRect = CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let cornerRadius = bodyRect.width * 0.225
    let bodyPath = CGPath(roundedRect: bodyRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

    ctx.saveGState()
    ctx.addPath(bodyPath)
    ctx.setFillColor(CGColor(srgbRed: 13.0 / 255.0, green: 17.0 / 255.0, blue: 23.0 / 255.0, alpha: 1.0))
    ctx.fillPath()
    ctx.restoreGState()

    let strokeWidth = max(1.0, s * 0.012)
    let strokeRect = bodyRect.insetBy(dx: strokeWidth / 2.0, dy: strokeWidth / 2.0)
    let strokeRadius = max(0.0, cornerRadius - strokeWidth / 2.0)
    let strokePath = CGPath(roundedRect: strokeRect, cornerWidth: strokeRadius, cornerHeight: strokeRadius, transform: nil)
    ctx.saveGState()
    ctx.addPath(strokePath)
    ctx.setStrokeColor(CGColor(srgbRed: 1.0, green: 1.0, blue: 1.0, alpha: 0.14))
    ctx.setLineWidth(strokeWidth)
    ctx.strokePath()
    ctx.restoreGState()

    let gridSize = bodyRect.width * 0.78
    let gridRect = CGRect(
        x: bodyRect.midX - gridSize / 2.0,
        y: bodyRect.midY - gridSize / 2.0,
        width: gridSize,
        height: gridSize
    )
    let fontSize = gridSize * (20.0 / 60.0)
    let font = NSFont(name: "Menlo-Bold", size: fontSize)
        ?? NSFont.monospacedSystemFont(ofSize: fontSize, weight: .semibold)

    ctx.textMatrix = .identity
    for glyph in iconGlyphs {
        let cellCenterX = gridRect.minX + gridSize * ((CGFloat(glyph.column) + 0.5) / 5.0)
        // scripts/site/figure.ts 60x60 viewBox: top=-6, row0 center=12 (y=18/60 from top), row1 center=36 (y=42/60 from top).
        let fractionFromTop: CGFloat = glyph.row == 0 ? (18.0 / 60.0) : (42.0 / 60.0)
        let cellCenterY = gridRect.maxY - gridSize * fractionFromTop

        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: glyph.color,
        ]
        let attrStr = NSAttributedString(string: glyph.text, attributes: attrs)
        let line = CTLineCreateWithAttributedString(attrStr)
        var ascent: CGFloat = 0
        var descent: CGFloat = 0
        var leading: CGFloat = 0
        let width = CGFloat(CTLineGetTypographicBounds(line, &ascent, &descent, &leading))
        let drawX = cellCenterX - width / 2.0
        let drawY = cellCenterY - (ascent - descent) / 2.0
        ctx.textPosition = CGPoint(x: drawX, y: drawY)
        CTLineDraw(line, ctx)
    }

    guard let cgImage = ctx.makeImage(),
          let outData = CFDataCreateMutable(kCFAllocatorDefault, 0),
          let destination = CGImageDestinationCreateWithData(outData, "public.png" as CFString, 1, nil)
    else {
        throw ComputerUseHelperError.message("Failed to encode PNG icon (\(size)x\(size))")
    }
    CGImageDestinationAddImage(destination, cgImage, nil)
    guard CGImageDestinationFinalize(destination) else {
        throw ComputerUseHelperError.message("Failed to finalize PNG icon (\(size)x\(size))")
    }
    return outData as Data
}

private func bigEndianUInt32(_ value: UInt32) -> Data {
    var be = value.bigEndian
    return Data(bytes: &be, count: MemoryLayout<UInt32>.size)
}

func writeAppIconIcns(to path: String) throws {
    // Emit only >=128px PNG chunks (`ic07`..`ic14`); macOS 27 IconServices corrupts small <64px chunks into rainbow scanlines.
    let distinctSizes = [128, 256, 512, 1024]
    var pngBySize: [Int: Data] = [:]
    for size in distinctSizes {
        pngBySize[size] = try renderAppIconPng(size: size)
    }

    let entries: [(String, Int)] = [
        ("ic07", 128),
        ("ic08", 256),
        ("ic09", 512),
        ("ic10", 1024),
        ("ic13", 256),
        ("ic14", 512),
    ]

    var chunks = Data()
    for (fourCC, size) in entries {
        guard let png = pngBySize[size] else { continue }
        guard let typeData = fourCC.data(using: .ascii), typeData.count == 4 else {
            throw ComputerUseHelperError.message("Invalid icns chunk type: \(fourCC)")
        }
        chunks.append(typeData)
        chunks.append(bigEndianUInt32(UInt32(8 + png.count)))
        chunks.append(png)
    }

    var icnsData = Data("icns".utf8)
    icnsData.append(bigEndianUInt32(UInt32(8 + chunks.count)))
    icnsData.append(chunks)

    let targetURL = URL(fileURLWithPath: path)
    try FileManager.default.createDirectory(at: targetURL.deletingLastPathComponent(), withIntermediateDirectories: true)
    try icnsData.write(to: targetURL, options: .atomic)
}
