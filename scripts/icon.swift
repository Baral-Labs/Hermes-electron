import AppKit
import Foundation

let fm = FileManager.default
try fm.createDirectory(atPath: "build/Mira.iconset", withIntermediateDirectories: true)
func render(_ pixels: Int, _ path: String) throws {
    let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    bitmap.size = NSSize(width: pixels, height: pixels)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
    let scale = CGFloat(pixels) / 1024
    let transform = NSAffineTransform()
    transform.scale(by: scale)
    transform.concat()
    let badge = NSBezierPath(roundedRect: NSRect(x: 76, y: 76, width: 872, height: 872), xRadius: 230, yRadius: 230)
    let gradient = NSGradient(starting: NSColor(calibratedRed: 0.30, green: 0.36, blue: 0.74, alpha: 1), ending: NSColor(calibratedRed: 0.60, green: 0.67, blue: 1.0, alpha: 1))!
    gradient.draw(in: badge, angle: 90)
    let wing = NSBezierPath()
    wing.move(to: NSPoint(x: 245, y: 366))
    wing.line(to: NSPoint(x: 345, y: 691))
    wing.line(to: NSPoint(x: 512, y: 489))
    wing.line(to: NSPoint(x: 679, y: 691))
    wing.line(to: NSPoint(x: 779, y: 366))
    wing.move(to: NSPoint(x: 345, y: 691))
    wing.line(to: NSPoint(x: 512, y: 331))
    wing.line(to: NSPoint(x: 679, y: 691))
    wing.lineWidth = 45
    wing.lineCapStyle = .round
    wing.lineJoinStyle = .round
    NSColor.white.setStroke()
    wing.stroke()
    NSGraphicsContext.restoreGraphicsState()
    try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}
for size in [16, 32, 128, 256, 512] {
    try render(size, "build/Mira.iconset/icon_\(size)x\(size).png")
    try render(size * 2, "build/Mira.iconset/icon_\(size)x\(size)@2x.png")
}
try render(1024, "build/icon.png")
