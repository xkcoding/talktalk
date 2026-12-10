// scroller — posts synthetic trackpad-style (continuous, phased) scroll-wheel
// events to one process with CGEvent.postToPid (public API; needs the
// Accessibility / post-event permission for the calling terminal).
//
// Usage: scroller [--tap pid|session|hid] --pid <pid> --x <gx> --y <gy> --mode drag|fling --duration <s> [--rate <hz>] [--speed <px/s>]
//   (x, y): global point in top-left-origin display coordinates, over the scroll view.
//   drag : a finger held on the trackpad moving at constant speed; direction flips every 1.6 s
//          (phase began -> changed* -> ended). Events at --rate Hz (default 240).
//   fling: short swipe (began, 4 changed, ended) followed by momentum-phase events at 60 Hz
//          with exponential decay, like the system trackpad driver; repeats, alternating direction.
import CoreGraphics
import Foundation

var tap = "pid"
var pid: pid_t = 0, gx = 0.0, gy = 0.0, mode = "drag", duration = 6.0, rate = 240.0, speed = 1500.0
var it = CommandLine.arguments.dropFirst().makeIterator()
while let k = it.next() {
  let v = it.next() ?? ""
  switch k {
  case "--pid": pid = pid_t(v) ?? 0
  case "--x": gx = Double(v) ?? 0
  case "--y": gy = Double(v) ?? 0
  case "--mode": mode = v
  case "--duration": duration = Double(v) ?? 6
  case "--rate": rate = Double(v) ?? 240
  case "--speed": speed = Double(v) ?? 1500
  case "--tap": tap = v
  default: break
  }
}

// Find the target's largest on-screen window (public CGWindowList API) so the event
// carries the window-under-pointer fields AppKit uses to route scroll events.
var windowID: Int64 = 0
if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
  var best = 0.0
  for w in list where (w[kCGWindowOwnerPID as String] as? Int32) == pid {
    let b = w[kCGWindowBounds as String] as? [String: Double] ?? [:]
    let area = (b["Width"] ?? 0) * (b["Height"] ?? 0)
    if area > best { best = area; windowID = Int64(w[kCGWindowNumber as String] as? Int ?? 0) }
  }
}
let src = CGEventSource(stateID: .hidSystemState)
// CGScrollPhase: began=1 changed=2 ended=4; CGMomentumScrollPhase: begin=1 continue=2 end=3
func post(dy: Double, phase: Int64, momentum: Int64) {
  guard let e = CGEvent(scrollWheelEvent2Source: src, units: .pixel, wheelCount: 1,
                        wheel1: Int32(dy.rounded()), wheel2: 0, wheel3: 0) else { return }
  e.location = CGPoint(x: gx, y: gy)
  e.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
  e.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: dy)
  e.setDoubleValueField(.scrollWheelEventFixedPtDeltaAxis1, value: dy)
  e.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
  e.setIntegerValueField(.scrollWheelEventMomentumPhase, value: momentum)
  if windowID != 0 {
    e.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: windowID)
    e.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: windowID)
  }
  switch tap {
  case "session": e.post(tap: .cgSessionEventTap)
  case "hid": e.post(tap: .cghidEventTap)
  default: e.postToPid(pid)
  }
}

func sleepUntil(_ t: Double) {
  let now = Date().timeIntervalSince1970
  if t > now { usleep(useconds_t((t - now) * 1e6)) }
}

let savedCursor = CGEvent(source: nil)?.location ?? .zero
let start = Date().timeIntervalSince1970
var posted = 0
if mode == "drag" {
  let dt = 1.0 / rate
  var dir = -1.0 // negative dy = content moves up = scroll towards the bottom
  var next = start
  while next - start < duration {
    let segEnd = min(start + duration, next + 1.6)
    post(dy: 0, phase: 1, momentum: 0); posted += 1
    next += dt
    while next < segEnd {
      sleepUntil(next)
      post(dy: dir * speed * dt, phase: 2, momentum: 0); posted += 1
      next += dt
    }
    post(dy: 0, phase: 4, momentum: 0); posted += 1
    dir = -dir
    next += 0.02
    sleepUntil(next)
  }
} else {
  var dir = -1.0
  while Date().timeIntervalSince1970 - start < duration {
    post(dy: 0, phase: 1, momentum: 0)
    for _ in 0..<4 { usleep(8_000); post(dy: dir * 40, phase: 2, momentum: 0) }
    usleep(8_000); post(dy: 0, phase: 4, momentum: 0)
    // Momentum: 60 Hz, v0 = 3000 px/s, decay ~ 0.95 per event (~1.4 s)
    var v = 3000.0 / 60.0
    post(dy: dir * v, phase: 0, momentum: 1)
    while v > 0.5 {
      usleep(16_667)
      v *= 0.95
      post(dy: dir * v, phase: 0, momentum: 2)
    }
    post(dy: 0, phase: 0, momentum: 3)
    posted += 1
    dir = -dir
    usleep(100_000)
  }
}
CGWarpMouseCursorPosition(savedCursor)  // restore the user's cursor
print("scroller: wid=\(windowID) mode=\(mode) posted=\(posted) elapsed=\(String(format: "%.2f", Date().timeIntervalSince1970 - start))s")
