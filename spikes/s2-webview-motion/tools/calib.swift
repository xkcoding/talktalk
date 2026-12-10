// calib — native reference window used to validate frameprobe.
//   calib ca <seconds>      Core Animation linear position animation (render server, display rate)
//   calib link60 <seconds>  CADisplayLink capped at 60 fps moving a layer (expected 60)
//   calib link120 <seconds> CADisplayLink requesting 120 fps (expected 120)
//   calib scroll <seconds>  NSScrollView with tall content (target for the scroll driver)
//   optional 3rd arg "top" raises the window above always-on-top windows
// Window: 600x320 at (80, 80) on the main (built-in) screen, title "s2-calib".
import AppKit
import QuartzCore

let mode = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "ca"
let seconds = CommandLine.arguments.count > 2 ? Double(CommandLine.arguments[2]) ?? 6 : 6
// optional 3rd arg "top": put the window above always-on-top windows (used for the under-load control)
let onTop = CommandLine.arguments.count > 3 && CommandLine.arguments[3] == "top"

final class LinkTarget: NSObject {
  let layer: CALayer
  var t0: CFTimeInterval = 0
  init(layer: CALayer) { self.layer = layer }
  @objc func tick(_ link: CADisplayLink) {
    if t0 == 0 { t0 = link.timestamp }
    let t = (link.timestamp - t0).truncatingRemainder(dividingBy: 2.0)
    let x = t < 1 ? t * 500 : (2 - t) * 500
    CATransaction.begin(); CATransaction.setDisableActions(true)
    layer.position = CGPoint(x: 40 + x, y: 150)
    CATransaction.commit()
  }
}

final class Delegate: NSObject, NSApplicationDelegate {
  var window: NSWindow!
  var target: LinkTarget?
  func applicationDidFinishLaunching(_ n: Notification) {
    let screen = NSScreen.screens[0]
    let rect = NSRect(x: screen.frame.minX + 80, y: screen.frame.maxY - 80 - 320, width: 600, height: 320)
    window = NSWindow(contentRect: rect, styleMask: [.titled], backing: .buffered, defer: false)
    window.title = "s2-calib"
    window.level = onTop ? .popUpMenu : .floating
    let view = NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 320))
    view.wantsLayer = true
    view.layer?.backgroundColor = NSColor.white.cgColor
    window.contentView = view
    let box = CALayer()
    box.backgroundColor = NSColor.systemBlue.cgColor
    box.bounds = CGRect(x: 0, y: 0, width: 60, height: 60)
    box.position = CGPoint(x: 40, y: 150)
    view.layer?.addSublayer(box)
    switch mode {
    case "ca":
      let a = CABasicAnimation(keyPath: "position.x")
      a.fromValue = 40; a.toValue = 540; a.duration = 1; a.autoreverses = true
      a.repeatCount = .infinity; a.timingFunction = CAMediaTimingFunction(name: .linear)
      box.add(a, forKey: "slide")
    case "link60", "link120":
      let fps: Float = mode == "link60" ? 60 : 120
      let t = LinkTarget(layer: box); target = t
      let link = view.displayLink(target: t, selector: #selector(LinkTarget.tick(_:)))
      link.preferredFrameRateRange = CAFrameRateRange(minimum: fps, maximum: fps, preferred: fps)
      link.add(to: .main, forMode: .common)
    case "scroll":
      box.removeFromSuperlayer()
      let sv = NSScrollView(frame: view.bounds)
      sv.hasVerticalScroller = true
      let doc = NSView(frame: NSRect(x: 0, y: 0, width: 600, height: 40000))
      doc.wantsLayer = true
      for i in 0..<1000 {
        let l = CALayer()
        l.frame = CGRect(x: 20 + CGFloat(i % 7) * 70, y: CGFloat(i) * 40, width: 60, height: 30)
        l.backgroundColor = NSColor(hue: CGFloat(i % 37) / 37, saturation: 0.6, brightness: 0.9, alpha: 1).cgColor
        doc.layer?.addSublayer(l)
      }
      sv.documentView = doc
      doc.scroll(NSPoint(x: 0, y: 20000))
      window.contentView = sv
    default: break
    }
    window.orderFrontRegardless()
    print("calib pid=\(getpid()) mode=\(mode)"); fflush(stdout)
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { NSApp.terminate(nil) }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let d = Delegate()
app.delegate = d
app.run()
