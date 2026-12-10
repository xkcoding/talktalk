// S5 stand-in app. Role comes from Info.plist key S5Role:
//   helper  option (d): LSUIElement tiny notifier, accessory policy, posts and exits.
//   shell   option (b): stand-in for the Tauri shell launched hidden: regular policy (Dock icon), posts and exits.
// Usage: s5app post --id ID --title T --body B [--t0 FILE] [--no-prompt] | status | request
import AppKit
import UserNotifications

let role = (Bundle.main.object(forInfoDictionaryKey: "S5Role") as? String) ?? "?"
let bundleId = Bundle.main.bundleIdentifier ?? "?"
let procStart = Date().timeIntervalSince1970 * 1000
func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

var args = Array(CommandLine.arguments.dropFirst())
let mode = args.isEmpty ? "status" : args.removeFirst()
func opt(_ name: String, _ def: String) -> String {
    if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
    return def
}
var t0 = procStart
if let f = args.firstIndex(of: "--t0"), f + 1 < args.count,
   let s = try? String(contentsOfFile: args[f + 1], encoding: .utf8), let v = Double(s.trimmingCharacters(in: .whitespacesAndNewlines)) { t0 = v }

func log(_ ev: String, _ extra: [String: Any] = [:]) {
    var d: [String: Any] = ["ev": ev, "id": bundleId, "build": BUILD_ID, "role": role, "tMs": Int(nowMs() - t0), "pid": getpid()]
    for (k, v) in extra { d[k] = v }
    if let data = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]), let s = String(data: data, encoding: .utf8) {
        print(s); fflush(stdout)
    }
}
func statusName(_ s: UNAuthorizationStatus) -> String {
    switch s { case .notDetermined: return "notDetermined"; case .denied: return "denied"; case .authorized: return "authorized"
    case .provisional: return "provisional"; case .ephemeral: return "ephemeral"; @unknown default: return "unknown" }
}

final class Delegate: NSObject, UNUserNotificationCenterDelegate, NSApplicationDelegate {
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler h: @escaping (UNNotificationPresentationOptions) -> Void) {
        log("willPresent"); h([.banner, .sound])
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        log("didFinishLaunching", ["policy": NSApp.activationPolicy().rawValue, "active": NSApp.isActive])
        run()
    }
    func applicationDidBecomeActive(_ n: Notification) { log("didBecomeActive") }
}

func finish(_ code: Int32) -> Never { log("exit", ["code": Int(code)]); exit(code) }

func run() {
    let center = UNUserNotificationCenter.current()
    center.getNotificationSettings { s in
        log("settings", ["auth": statusName(s.authorizationStatus), "alert": s.alertSetting.rawValue, "sound": s.soundSetting.rawValue,
                         "alertStyle": s.alertStyle.rawValue, "lock": s.lockScreenSetting.rawValue, "center": s.notificationCenterSetting.rawValue])
        if mode == "status" { finish(0) }
        let proceed: (Bool, String) -> Void = { granted, how in
            log("authResult", ["granted": granted, "how": how])
            if mode == "request" { finish(granted ? 0 : 3) }
            if !granted && !args.contains("--force-add") { finish(3) }
            post(center)
        }
        switch s.authorizationStatus {
        case .authorized, .provisional, .ephemeral: proceed(true, "already")
        case .denied: proceed(false, "already")
        case .notDetermined:
            if args.contains("--no-prompt") { finish(5) }
            log("requestingAuth")
            center.requestAuthorization(options: args.contains("--provisional") ? [.alert, .sound, .provisional] : [.alert, .sound]) { ok, err in
                proceed(ok, err == nil ? "prompt" : "error:\(err!.localizedDescription)")
            }
        @unknown default: finish(4)
        }
    }
}

func post(_ center: UNUserNotificationCenter) {
    let c = UNMutableNotificationContent()
    c.title = opt("--title", "S5 title"); c.body = opt("--body", "S5 body"); c.sound = nil
    let id = opt("--id", UUID().uuidString)
    let tReq = nowMs()
    center.add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { err in
        log("added", ["err": err?.localizedDescription ?? "none", "addMs": Int(nowMs() - tReq)])
        if err != nil { finish(4) }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
            center.getDeliveredNotifications { list in
                log("delivered", ["count": list.count, "hasId": list.contains { $0.request.identifier == id }])
                let stay = Double(opt("--stay", "0")) ?? 0
                DispatchQueue.main.asyncAfter(deadline: .now() + stay) { finish(0) }
            }
        }
    }
}

log("main", ["argv": CommandLine.arguments.joined(separator: " ")])
let app = NSApplication.shared
let del = Delegate()
app.delegate = del
UNUserNotificationCenter.current().delegate = del
app.setActivationPolicy(role == "helper" ? .accessory : .regular)
app.run()
