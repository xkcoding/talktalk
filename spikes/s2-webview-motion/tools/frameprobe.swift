// frameprobe — external on-screen frame-cadence probe (public API only).
//
// Captures a region of one window with ScreenCaptureKit at up to 240 fps,
// hashes every delivered frame, and records the WindowServer display time of
// each frame whose pixels differ from the previous one. While the content under
// the ROI moves continuously (scroll, linear animation), the interval between
// distinct frames is the on-screen frame interval of that content.
//
// Usage: frameprobe --pid <pid> [--title <substr>] --roi x,y,w,h --duration <s> --out <file.json> [--label <s>]
//   ROI is in window points, origin at the window frame's top-left (title bar included).

import AppKit
import CoreMedia
import Foundation
import ScreenCaptureKit

struct Args {
  var pid: pid_t = 0
  var title: String? = nil
  var roi = CGRect.zero
  var duration: Double = 5
  var out = "frameprobe.json"
  var label = ""
  var warmup: Double = 0.5
  var source = "window"   // window | display
  var clock = "pts"       // pts | disp | arr : clock used for the headline numbers
}

func parseArgs() -> Args {
  var a = Args()
  var it = CommandLine.arguments.dropFirst().makeIterator()
  while let k = it.next() {
    let v = it.next() ?? ""
    switch k {
    case "--pid": a.pid = pid_t(v) ?? 0
    case "--title": a.title = v
    case "--roi":
      let p = v.split(separator: ",").compactMap { Double($0) }
      if p.count == 4 { a.roi = CGRect(x: p[0], y: p[1], width: p[2], height: p[3]) }
    case "--duration": a.duration = Double(v) ?? 5
    case "--out": a.out = v
    case "--label": a.label = v
    case "--warmup": a.warmup = Double(v) ?? 0.5
    case "--source": a.source = v
    case "--clock": a.clock = v
    default: break
    }
  }
  return a
}

let timebase: mach_timebase_info_data_t = { var t = mach_timebase_info_data_t(); mach_timebase_info(&t); return t }()
func machToMs(_ t: UInt64) -> Double { Double(t) * Double(timebase.numer) / Double(timebase.denom) / 1e6 }

final class Collector: NSObject, SCStreamOutput, SCStreamDelegate {
  let lock = NSLock()
  var lastHash: UInt64 = 0
  // For each frame with new pixels: (presentation timestamp ms, SCK displayTime ms, callback arrival ms)
  var distinct: [(pts: Double, disp: Double, arr: Double)] = []
  var delivered = 0             // .complete frames delivered
  var idle = 0                  // .idle frames delivered
  var recording = false
  var error: Error?
  func setRecording(_ on: Bool) { lock.withLock { recording = on } }

  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen else { return }
    guard let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
          let info = atts.first,
          let rawStatus = info[.status] as? Int,
          let status = SCFrameStatus(rawValue: rawStatus) else { return }
    if status != .complete { lock.lock(); if recording { idle += 1 }; lock.unlock(); return }
    guard let pb = CMSampleBufferGetImageBuffer(sb) else { return }
    let arrival = machToMs(mach_absolute_time())
    let displayTime = machToMs((info[.displayTime] as? UInt64) ?? 0)
    let pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb)) * 1000

    CVPixelBufferLockBaseAddress(pb, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(pb) else { return }
    let bpr = CVPixelBufferGetBytesPerRow(pb)
    let h = CVPixelBufferGetHeight(pb)
    let w = CVPixelBufferGetWidth(pb)
    // FNV-1a over 64-bit words of every row (exact, no sampling).
    var hash: UInt64 = 0xcbf29ce484222325
    let wordsPerRow = (w * 4) / 8
    for y in 0..<h {
      let row = base.advanced(by: y * bpr).assumingMemoryBound(to: UInt64.self)
      for x in 0..<wordsPerRow {
        hash = (hash ^ row[x]) &* 0x100000001b3
      }
    }
    lock.lock()
    if recording { delivered += 1 }
    if hash != lastHash {
      lastHash = hash
      if recording { distinct.append((pts, displayTime, arrival)) }
    }
    lock.unlock()
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) { self.error = error }
}

func percentile(_ s: [Double], _ p: Double) -> Double {
  if s.isEmpty { return 0 }
  let idx = min(s.count - 1, max(0, Int((p / 100.0) * Double(s.count - 1))))
  return s[idx]
}

@main
struct Main {
  static func main() async {
    _ = NSApplication.shared  // initialise the CoreGraphics session before SCK / NSScreen
    let a = parseArgs()
    do {
      let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      let candidates = content.windows.filter { w in
        (a.pid == 0 || w.owningApplication?.processID == a.pid) &&
        (a.title == nil || (w.title ?? "").contains(a.title!)) &&
        w.windowLayer >= 0 && w.windowLayer < 200 && w.frame.width > 200 && w.frame.height > 150
      }
      guard let win = candidates.first else {
        FileHandle.standardError.write("frameprobe: window not found for pid \(a.pid)\n".data(using: .utf8)!)
        exit(2)
      }
      let roi = a.roi == .zero ? CGRect(origin: .zero, size: win.frame.size) : a.roi
      let filter: SCContentFilter
      var sourceRect = roi
      if a.source == "display" {
        // Capture the display the window is on; ROI translated to display points.
        guard let disp = content.displays.first(where: { $0.frame.contains(CGPoint(x: win.frame.midX, y: win.frame.midY)) }) else {
          FileHandle.standardError.write("frameprobe: display not found\n".data(using: .utf8)!); exit(2)
        }
        filter = SCContentFilter(display: disp, excludingWindows: [])
        sourceRect = CGRect(x: win.frame.minX - disp.frame.minX + roi.minX, y: win.frame.minY - disp.frame.minY + roi.minY,
                            width: roi.width, height: roi.height)
      } else {
        filter = SCContentFilter(desktopIndependentWindow: win)
      }
      let scale = CGFloat(filter.pointPixelScale)
      let cfg = SCStreamConfiguration()
      cfg.sourceRect = sourceRect
      cfg.width = Int(roi.width * scale)
      cfg.height = Int(roi.height * scale)
      cfg.minimumFrameInterval = CMTime(value: 1, timescale: 240)
      cfg.queueDepth = 8
      cfg.pixelFormat = kCVPixelFormatType_32BGRA
      cfg.showsCursor = false
      cfg.capturesAudio = false

      let screen = NSScreen.screens.first { $0.frame.contains(CGPoint(x: win.frame.midX, y: NSScreen.screens[0].frame.maxY - win.frame.midY)) }
      let col = Collector()
      let stream = SCStream(filter: filter, configuration: cfg, delegate: col)
      try stream.addStreamOutput(col, type: .screen, sampleHandlerQueue: DispatchQueue(label: "probe", qos: .userInteractive))
      try await stream.startCapture()
      try await Task.sleep(nanoseconds: UInt64(a.warmup * 1e9))
      col.setRecording(true)
      let t0 = mach_absolute_time()
      try await Task.sleep(nanoseconds: UInt64(a.duration * 1e9))
      col.setRecording(false)
      let t1 = mach_absolute_time()
      do { try await stream.stopCapture() } catch { col.error = col.error ?? error }

      func series(_ k: String) -> [Double] {
        col.distinct.map { k == "disp" ? $0.disp : (k == "arr" ? $0.arr : $0.pts) }
      }
      func ivs(_ t: [Double]) -> [Double] { t.count > 1 ? (1..<t.count).map { t[$0] - t[$0 - 1] } : [] }
      var clocks: [String: Any] = [:]
      for k in ["pts", "disp", "arr"] {
        let iv = ivs(series(k)).sorted()
        clocks[k] = ["median": percentile(iv, 50), "p99": percentile(iv, 99), "max": iv.last ?? 0,
                     "over12_5ms": iv.filter { $0 > 12.5 }.count, "over16_7ms": iv.filter { $0 > 16.7 }.count]
      }
      let times = series(a.clock)
      var intervals: [Double] = []
      if times.count > 1 { for i in 1..<times.count { intervals.append(times[i] - times[i - 1]) } }
      let sorted = intervals.sorted()
      let wall = machToMs(t1 - t0)
      let span = times.count > 1 ? times.last! - times.first! : 0
      let refresh = Double(screen?.maximumFramesPerSecond ?? 0)
      let vsync = refresh > 0 ? 1000.0 / refresh : 8.333
      // Bucket intervals by number of refresh periods.
      var buckets: [String: Int] = [:]
      for iv in intervals {
        let n = max(1, Int((iv / vsync).rounded()))
        buckets[n >= 6 ? "6+" : String(n), default: 0] += 1
      }
      let result: [String: Any] = [
        "label": a.label,
        "source": a.source,
        "clock": a.clock,
        "clocks": clocks,
        "pid": a.pid,
        "window": ["title": win.title ?? "", "frame": [win.frame.origin.x, win.frame.origin.y, win.frame.width, win.frame.height]],
        "roi": [roi.origin.x, roi.origin.y, roi.width, roi.height],
        "pointPixelScale": scale,
        "screen": screen?.localizedName ?? "unknown",
        "screenMaxFPS": refresh,
        "durationMs": wall,
        "deliveredComplete": col.delivered,
        "deliveredIdle": col.idle,
        "distinctFrames": times.count,
        "distinctFps": span > 0 ? Double(times.count - 1) / (span / 1000.0) : 0.0,
        "intervalMs": [
          "median": percentile(sorted, 50), "p95": percentile(sorted, 95), "p99": percentile(sorted, 99),
          "max": sorted.last ?? 0.0, "mean": intervals.isEmpty ? 0.0 : intervals.reduce(0, +) / Double(intervals.count),
        ],
        "over12_5ms": intervals.filter { $0 > 12.5 }.count,
        "over16_7ms": intervals.filter { $0 > 16.7 }.count,
        "over25ms": intervals.filter { $0 > 25.0 }.count,
        "periodsHistogram": buckets,
        "intervals": intervals.map { ($0 * 1000).rounded() / 1000 },
        "streamError": col.error.map { "\($0)" } ?? NSNull(),
      ]
      let data = try JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys])
      try data.write(to: URL(fileURLWithPath: a.out))
      let fps = (result["distinctFps"] as? Double) ?? 0
      print(String(format: "frameprobe[%@]: distinct=%d fps=%.1f median=%.2fms p99=%.2fms max=%.2fms >12.5=%d >16.7=%d hist=%@",
                   a.label, times.count, fps, percentile(sorted, 50), percentile(sorted, 99), sorted.last ?? 0,
                   intervals.filter { $0 > 12.5 }.count, intervals.filter { $0 > 16.7 }.count, buckets.description))
    } catch {
      FileHandle.standardError.write("frameprobe error: \(error)\n".data(using: .utf8)!)
      exit(1)
    }
  }
}
