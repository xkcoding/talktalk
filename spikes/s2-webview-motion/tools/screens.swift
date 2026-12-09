import AppKit
for (i, s) in NSScreen.screens.enumerated() {
  let id = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID ?? 0
  let mode = CGDisplayCopyDisplayMode(id)
  print("screen[\(i)] name=\(s.localizedName) id=\(id) builtin=\(CGDisplayIsBuiltin(id) != 0) frame=\(s.frame) maxFPS=\(s.maximumFramesPerSecond) minInterval=\(s.minimumRefreshInterval) maxInterval=\(s.maximumRefreshInterval) modeRefresh=\(mode?.refreshRate ?? -1) main=\(s == NSScreen.main)")
}
