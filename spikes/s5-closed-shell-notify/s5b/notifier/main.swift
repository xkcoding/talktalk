// S5b notifier helper (LSUIElement), nested inside the main app bundle.
//   notifier status                         print the authorization state word, exit 0
//   notifier request [--provisional]        ask for permission (blocks until answered), print the state word
//   notifier post --id ID --title T --body B [--url URL]
//                                           read authorization first; add the request; exit 0.
//                                           denied -> 3, notDetermined -> 5 (never prompts), add error -> 4
//   notifier   (no mode: launched by LaunchServices because the owner clicked a banner)
//                                           set the delegate at once, wait for didReceive, open the enclosing
//                                           main app at the notification's URL, exit.
// Events are printed as JSON lines and appended to $S5B_NOTIFIER_LOG (default /tmp/s5b-notifier-events.log),
// because a LaunchServices launch has no stdout.
import AppKit
import UserNotifications

let bundleId = Bundle.main.bundleIdentifier ?? "?"
func nowMs() -> Int { Int(Date().timeIntervalSince1970 * 1000) }

var args = Array(CommandLine.arguments.dropFirst())
let mode = args.isEmpty ? "listen" : args.removeFirst()
func opt(_ name: String, _ def: String) -> String {
    if let i = args.firstIndex(of: name), i + 1 < args.count { return args[i + 1] }
    return def
}

let logPath = ProcessInfo.processInfo.environment["S5B_NOTIFIER_LOG"] ?? "/tmp/s5b-notifier-events.log"
func log(_ ev: String, _ extra: [String: Any] = [:]) {
    var d: [String: Any] = ["ev": ev, "id": bundleId, "mode": mode, "tEpochMs": nowMs(), "pid": getpid()]
    for (k, v) in extra { d[k] = v }
    guard let data = try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys]),
          let s = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
    if let h = FileHandle(forWritingAtPath: logPath) ?? {
        FileManager.default.createFile(atPath: logPath, contents: nil); return FileHandle(forWritingAtPath: logPath) }() {
        h.seekToEndOfFile(); h.write((s + "\n").data(using: .utf8)!); try? h.close()
    }
}
func statusName(_ s: UNAuthorizationStatus) -> String {
    switch s { case .notDetermined: return "notDetermined"; case .denied: return "denied"; case .authorized: return "authorized"
    case .provisional: return "provisional"; case .ephemeral: return "ephemeral"; @unknown default: return "unknown" }
}
func finish(_ code: Int32) -> Never { log("exit", ["code": Int(code)]); exit(code) }

/// The main app is the nearest enclosing *.app that is not this helper (works for Contents/Helpers and
/// Contents/Library/LoginItems).
func enclosingMainApp() -> URL? {
    var u = Bundle.main.bundleURL.deletingLastPathComponent()
    while u.path != "/" {
        if u.pathExtension == "app" { return u }
        u = u.deletingLastPathComponent()
    }
    return nil
}

func openMainApp(url: String, then done: @escaping () -> Void) {
    guard let app = enclosingMainApp() else { log("noMainApp"); done(); return }
    let cfg = NSWorkspace.OpenConfiguration()
    cfg.activates = true
    NSWorkspace.shared.open([URL(string: url)!], withApplicationAt: app, configuration: cfg) { running, err in
        log("openedMainApp", ["app": app.path, "url": url, "err": err?.localizedDescription ?? "none",
                              "mainPid": running?.processIdentifier ?? -1, "mainBundle": running?.bundleIdentifier ?? "?"])
        done()
    }
}

final class Delegate: NSObject, UNUserNotificationCenterDelegate, NSApplicationDelegate {
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification,
                                withCompletionHandler h: @escaping (UNNotificationPresentationOptions) -> Void) {
        log("willPresent"); h([.banner, .sound])
    }
    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse,
                                withCompletionHandler h: @escaping () -> Void) {
        let id = r.notification.request.identifier
        let url = (r.notification.request.content.userInfo["url"] as? String) ?? "talktalk-s5b://attention/\(id)"
        log("didReceive", ["action": r.actionIdentifier, "requestId": id, "url": url])
        openMainApp(url: url) { h(); finish(0) }
    }
    func applicationDidFinishLaunching(_ n: Notification) {
        log("didFinishLaunching", ["argv": CommandLine.arguments.joined(separator: " ")])
        run()
    }
}

func run() {
    let center = UNUserNotificationCenter.current()
    if mode == "listen" {
        // Launched by the banner click: the delegate is already set; give the response time to arrive.
        DispatchQueue.main.asyncAfter(deadline: .now() + Double(opt("--wait", "10"))!) { log("noResponse"); finish(6) }
        return
    }
    if mode == "open-main" {
        // Second half of a click only (no notification involved): open the enclosing main app at --url.
        openMainApp(url: opt("--url", "talktalk-s5b://attention/manual")) { finish(0) }
        return
    }
    center.getNotificationSettings { s in
        let st = statusName(s.authorizationStatus)
        log("settings", ["auth": st, "alertStyle": s.alertStyle.rawValue])
        switch mode {
        case "status": print(st); finish(0)
        case "request":
            if s.authorizationStatus != .notDetermined { print(st); finish(0) }
            log("requestingAuth")
            let opts: UNAuthorizationOptions = args.contains("--provisional") ? [.alert, .sound, .provisional] : [.alert, .sound]
            // The first request by a never-seen bundle id can fail at once with "Notifications are not
            // allowed for this application" (no prompt shown); the second attempt works (S5b finding).
            func attempt(_ n: Int) {
                let t = nowMs()
                center.requestAuthorization(options: opts) { ok, err in
                    log("authResult", ["granted": ok, "err": err?.localizedDescription ?? "none", "attempt": n, "ms": nowMs() - t])
                    if !ok && err != nil && n == 1 && nowMs() - t < 3000 {
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { attempt(2) }
                    } else { print(ok ? "authorized" : "denied"); finish(ok ? 0 : 3) }
                }
            }
            attempt(1)
        case "post":
            switch s.authorizationStatus {
            case .authorized, .provisional, .ephemeral: post(center)
            case .denied: finish(3)
            default: finish(5)
            }
        default: log("usage"); finish(2)
        }
    }
}

func post(_ center: UNUserNotificationCenter) {
    let c = UNMutableNotificationContent()
    c.title = opt("--title", "S5b title"); c.body = opt("--body", "S5b body")
    let id = opt("--id", UUID().uuidString)
    c.userInfo = ["url": opt("--url", "talktalk-s5b://attention/\(id)")]
    center.add(UNNotificationRequest(identifier: id, content: c, trigger: nil)) { err in
        log("added", ["err": err?.localizedDescription ?? "none", "requestId": id])
        finish(err == nil ? 0 : 4)
    }
}

log("main", ["argv": CommandLine.arguments.joined(separator: " ")])
let app = NSApplication.shared
let del = Delegate()
app.delegate = del
UNUserNotificationCenter.current().delegate = del
app.setActivationPolicy(.accessory)
app.run()
