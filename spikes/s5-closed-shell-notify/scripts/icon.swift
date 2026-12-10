import AppKit
let out = CommandLine.arguments[1]
let sizes = [16, 32, 64, 128, 256, 512, 1024]
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
for s in sizes {
    let img = NSImage(size: NSSize(width: s, height: s))
    img.lockFocus()
    NSColor(calibratedRed: 0.95, green: 0.45, blue: 0.1, alpha: 1).setFill()
    NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: s, height: s), xRadius: CGFloat(s) * 0.22, yRadius: CGFloat(s) * 0.22).fill()
    let a: [NSAttributedString.Key: Any] = [.font: NSFont.boldSystemFont(ofSize: CGFloat(s) * 0.6), .foregroundColor: NSColor.white]
    let t = NSAttributedString(string: "T", attributes: a); let z = t.size()
    t.draw(at: NSPoint(x: (CGFloat(s) - z.width) / 2, y: (CGFloat(s) - z.height) / 2))
    img.unlockFocus()
    let rep = NSBitmapImageRep(data: img.tiffRepresentation!)!
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/p\(s).png"))
}
