// Polls the frontmost app and the S5 apps' state every 10 ms; prints transitions with ms since start.
// Usage: s5mon SECONDS [T0FILE]
import AppKit
let secs = Double(CommandLine.arguments.dropFirst().first ?? "6") ?? 6
var t0 = Date().timeIntervalSince1970 * 1000
if CommandLine.arguments.count > 2, let s = try? String(contentsOfFile: CommandLine.arguments[2], encoding: .utf8), let v = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)) { t0 = v }
func ms() -> Int { Int(Date().timeIntervalSince1970 * 1000 - t0) }
var lastFront = "", seen: [String: String] = [:]
let end = Date().addingTimeInterval(secs)
while Date() < end {
    let f = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "-"
    if f != lastFront { print("\(ms()) front \(f)"); lastFront = f }
    for a in NSWorkspace.shared.runningApplications {
        guard let b = a.bundleIdentifier, b.hasPrefix("dev.talktalk.spike.s5") else { continue }
        let st = "pid=\(a.processIdentifier) policy=\(a.activationPolicy.rawValue) hidden=\(a.isHidden) active=\(a.isActive) launched=\(a.isFinishedLaunching)"
        if seen[b] != st { print("\(ms()) app \(b) \(st)"); seen[b] = st }
    }
    for (b, _) in seen where !NSWorkspace.shared.runningApplications.contains(where: { $0.bundleIdentifier == b }) { print("\(ms()) gone \(b)"); seen[b] = nil }
    RunLoop.current.run(until: Date().addingTimeInterval(0.01))
}
