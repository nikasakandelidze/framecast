// Lists on-screen windows and displays, or follows one window's position, for the
// "crop to a window" recording mode. Compiled on first use by server/windows.ts.
//
//   window-helper list          -> one JSON object: { displays: [...], windows: [...], screenAccess: bool }
//                                  (without Screen Recording permission macOS hides window titles, so
//                                  screenAccess: false tells the app to explain why they're blank)
//   window-helper watch <id>    -> one JSON line per change in that window's bounds; {"gone":true} if it closes
//
// All rectangles are in global display points, origin at the top-left of the main display
// (the coordinate space CGWindowList and CGDisplayBounds share).
import CoreGraphics
import Foundation

func rectJSON(_ r: CGRect) -> [String: Double] {
    ["x": Double(r.origin.x), "y": Double(r.origin.y), "w": Double(r.size.width), "h": Double(r.size.height)]
}

func displays() -> [[String: Any]] {
    var count: UInt32 = 0
    CGGetActiveDisplayList(0, nil, &count)
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    CGGetActiveDisplayList(count, &ids, &count)
    return ids.map { id in
        let mode = CGDisplayCopyDisplayMode(id)
        return [
            "id": Int(id),
            "bounds": rectJSON(CGDisplayBounds(id)),
            "pixelWidth": mode?.pixelWidth ?? 0,
            "pixelHeight": mode?.pixelHeight ?? 0,
            "main": CGDisplayIsMain(id) != 0,
        ]
    }
}

func windowInfo() -> [[String: Any]] {
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    return (CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]]) ?? []
}

func bounds(of w: [String: Any]) -> CGRect? {
    guard let b = w[kCGWindowBounds as String] as! CFDictionary? else { return nil }
    return CGRect(dictionaryRepresentation: b)
}

func list() {
    let wins: [[String: Any]] = windowInfo().compactMap { w in
        guard (w[kCGWindowLayer as String] as? Int) == 0,
              let id = w[kCGWindowNumber as String] as? Int,
              let r = bounds(of: w), r.width >= 120, r.height >= 80 else { return nil }
        return [
            "id": id,
            "app": (w[kCGWindowOwnerName as String] as? String) ?? "",
            "title": (w[kCGWindowName as String] as? String) ?? "",
            "bounds": rectJSON(r),
        ]
    }
    let out: [String: Any] = ["displays": displays(), "windows": wins, "screenAccess": CGPreflightScreenCaptureAccess()]
    let data = try! JSONSerialization.data(withJSONObject: out)
    FileHandle.standardOutput.write(data)
}

func watch(_ id: Int) {
    setvbuf(stdout, nil, _IOLBF, 0)
    var last: CGRect?
    while true {
        // Orphaned (the server died without killing us): stop instead of polling forever.
        if getppid() == 1 { exit(0) }
        let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(id)) as? [[String: Any]]
        guard let w = info?.first, let r = bounds(of: w) else {
            print("{\"gone\":true}")
            exit(0)
        }
        if r != last {
            last = r
            let data = try! JSONSerialization.data(withJSONObject: rectJSON(r))
            print(String(data: data, encoding: .utf8)!)
        }
        usleep(33_000)
    }
}

let args = CommandLine.arguments
if args.count >= 2, args[1] == "list" {
    list()
} else if args.count >= 3, args[1] == "watch", let id = Int(args[2]) {
    watch(id)
} else {
    FileHandle.standardError.write("usage: window-helper list | watch <windowId>\n".data(using: .utf8)!)
    exit(2)
}
