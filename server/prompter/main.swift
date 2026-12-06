// Framecast's teleprompter helper: Notch Prompter's prompter panel, driven entirely by the
// Framecast web app. server/prompter.ts compiles this folder on first use, starts it, and talks
// to it with one JSON object per line.
//
// stdin (commands; any of them may carry "settings": {...} and "text": "..." to apply first):
//   {"cmd":"start", "countdown": 0}   show the prompter and start reading from the top
//   {"cmd":"stop"}                    hide it
//   {"cmd":"toggle" | "pause" | "resume" | "restart" | "faster" | "slower" | "next" | "prev"}
//   {"cmd":"jump", "index": 2}        go to a section
//   {"cmd":"update"}                  just apply settings / text
//   {"cmd":"quit"}
// stdout (events):
//   {"event":"status", ...}           whenever the prompter's state changes (see `status()`)
//
// The panel is always hidden from screen capture (sharingType = .none), so it never shows up in
// Framecast recordings, screenshots or screen shares. When stdin closes (the server stopped), it quits.
import AppKit
import Combine

signal(SIGPIPE, SIG_IGN)

// The throwing write: the legacy `write(_:)` raises an Objective-C exception (a crash) on a closed pipe.
func log(_ s: String) {
    try? FileHandle.standardError.write(contentsOf: Data("[prompter] \(s)\n".utf8))
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory) // no Dock icon, no menu bar, never takes focus from what you record

let controller = PrompterController.shared
let settings = AppSettings.shared
HotKeys.shared.registerDefaults(controller: controller)

func handle(_ j: [String: Any]) {
    if let s = j["settings"] as? [String: Any] { settings.apply(s) }
    if let t = j["text"] as? String { controller.setScript(t) }
    switch j["cmd"] as? String {
    case "start":
        controller.start(text: controller.lastText, countdown: (j["countdown"] as? NSNumber)?.intValue)
    case "stop": controller.stop()
    case "toggle": controller.startOrToggle()
    case "pause": controller.setPaused(true)
    case "resume": controller.setPaused(false)
    case "restart": controller.restart()
    case "faster": controller.faster()
    case "slower": controller.slower()
    case "next": controller.nextCue()
    case "prev": controller.previousCue()
    case "jump": if let i = (j["index"] as? NSNumber)?.intValue { controller.jump(to: i) }
    case "quit": controller.stop(); DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { exit(0) }
    default: break
    }
    publish()
}

func status() -> [String: Any] {
    let max = controller.maxOffset
    let progress = max > 0 ? min(1, controller.offset / max) : 0
    return [
        "event": "status",
        "active": controller.isActive,
        "paused": controller.isPaused,
        "countdown": controller.countdown as Any? ?? NSNull(),
        "ended": controller.reachedEnd,
        "speedLevel": settings.speedLevel,
        "progress": (Double(progress) * 100).rounded() / 100,
        "cue": controller.currentCue,
        "cues": controller.sections.map(\.menuTitle),
        "remaining": Int(Swift.max(max - controller.offset, 0) / CGFloat(Swift.max(settings.speed, 1))),
        "mode": controller.isActive ? (controller.isFloating ? "floating" : "notch") : settings.prompterMode.rawValue,
        "hasNotch": NSScreen.screens.contains { $0.safeAreaInsets.top > 0 },
        "shortcutsInUse": HotKeys.list.filter { HotKeys.shared.unavailable.contains($0.keyCode) }.map(\.label),
    ]
}

var lastStatus = ""
func publish() {
    let s = status()
    guard let d = try? JSONSerialization.data(withJSONObject: s, options: .sortedKeys),
          let str = String(data: d, encoding: .utf8), str != lastStatus else { return }
    lastStatus = str
    try? FileHandle.standardOutput.write(contentsOf: d + Data("\n".utf8))
}

// Changes made on the panel itself or with the ⌃⌥ shortcuts reach the web app through these.
let ticker = Timer(timeInterval: 0.25, repeats: true) { _ in publish() }
RunLoop.main.add(ticker, forMode: .common)

var pending = Data()
FileHandle.standardInput.readabilityHandler = { h in
    let chunk = h.availableData
    if chunk.isEmpty { // Framecast's server went away
        h.readabilityHandler = nil
        DispatchQueue.main.async { exit(0) }
        return
    }
    pending.append(chunk)
    while let nl = pending.firstIndex(of: 0x0A) {
        let line = pending.subdata(in: pending.startIndex..<nl)
        pending.removeSubrange(pending.startIndex...nl)
        if let obj = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] {
            DispatchQueue.main.async { handle(obj) }
        }
    }
}

publish()
app.run()
