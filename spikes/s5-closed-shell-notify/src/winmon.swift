// winmon SECONDS : prints on-screen windows (CGWindowList, no screen-recording needed for owner/bounds) of apps named s5app
import AppKit
import CoreGraphics
let end = Date().addingTimeInterval(Double(CommandLine.arguments.dropFirst().first ?? "3") ?? 3)
var seen = Set<String>()
while Date() < end {
    let l = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in l where (w[kCGWindowOwnerName as String] as? String) == "s5app" || (w[kCGWindowOwnerName as String] as? String)?.hasPrefix("S5") == true {
        let k = "\(w[kCGWindowOwnerName as String] ?? "") layer=\(w[kCGWindowLayer as String] ?? "") bounds=\(w[kCGWindowBounds as String] ?? "")"
        if seen.insert(k).inserted { print("window:", k) }
    }
    RunLoop.current.run(until: Date().addingTimeInterval(0.01))
}
print("done; windows seen:", seen.count)
