// Taken from Notch Prompter (~/notch-teleprompter) unchanged except where noted.
import Carbon
import AppKit

/// System-wide shortcuts via Carbon hot keys (no Accessibility permission needed).
final class HotKeys {
    static let shared = HotKeys()

    private var refs: [EventHotKeyRef] = []
    private var actions: [UInt32: () -> Void] = [:]
    private var nextID: UInt32 = 1
    private var handlerInstalled = false
    fileprivate static let signature = OSType(0x4E505450) // 'NPTP'
    /// Key codes whose shortcut is already taken by another app.
    private(set) var unavailable: Set<Int> = []

    struct Shortcut {
        let keyCode: Int
        let label: String
        let title: String
    }

    /// Control + Option shortcuts, listed for the Settings window too.
    static let list: [Shortcut] = [
        Shortcut(keyCode: kVK_Space, label: "⌃⌥Space", title: "Start / pause"),
        Shortcut(keyCode: kVK_UpArrow, label: "⌃⌥↑", title: "Faster"),
        Shortcut(keyCode: kVK_DownArrow, label: "⌃⌥↓", title: "Slower"),
        Shortcut(keyCode: kVK_RightArrow, label: "⌃⌥→", title: "Next section"),
        Shortcut(keyCode: kVK_LeftArrow, label: "⌃⌥←", title: "Previous section"),
        Shortcut(keyCode: kVK_ANSI_R, label: "⌃⌥R", title: "Back to start"),
        Shortcut(keyCode: kVK_Escape, label: "⌃⌥Esc", title: "Stop prompter"),
    ]

    func registerDefaults(controller: PrompterController) {
        // Idempotent: registering a combo we already hold fails, which would wrongly mark it "in use".
        unregisterAll()
        let mods = UInt32(controlKey | optionKey)
        let handlers: [Int: () -> Void] = [
            kVK_Space: { controller.startOrToggle() },
            kVK_UpArrow: { controller.faster() },
            kVK_DownArrow: { controller.slower() },
            kVK_RightArrow: { controller.nextCue() },
            kVK_LeftArrow: { controller.previousCue() },
            kVK_ANSI_R: { controller.restart() },
            kVK_Escape: { controller.stop() },
        ]
        for (key, action) in handlers {
            if !register(keyCode: UInt32(key), modifiers: mods, action: action) {
                unavailable.insert(key)
                log("Shortcut for key \(key) is in use by another app")
            }
        }
    }

    @discardableResult
    func register(keyCode: UInt32, modifiers: UInt32, action: @escaping () -> Void) -> Bool {
        installHandlerIfNeeded()
        let id = nextID
        nextID += 1
        var ref: EventHotKeyRef?
        let hotKeyID = EventHotKeyID(signature: Self.signature, id: id)
        let status = RegisterEventHotKey(keyCode, modifiers, hotKeyID, GetApplicationEventTarget(), 0, &ref)
        guard status == noErr, let ref else { return false }
        refs.append(ref)
        actions[id] = action
        return true
    }

    func unregisterAll() {
        refs.forEach { UnregisterEventHotKey($0) }
        refs.removeAll()
        actions.removeAll()
        unavailable.removeAll()
    }

    fileprivate func fire(_ id: UInt32) {
        actions[id]?()
    }

    private func installHandlerIfNeeded() {
        guard !handlerInstalled else { return }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let status = InstallEventHandler(GetApplicationEventTarget(), { _, event, _ -> OSStatus in
            var hk = EventHotKeyID()
            let status = GetEventParameter(event, EventParamName(kEventParamDirectObject),
                                           EventParamType(typeEventHotKeyID), nil,
                                           MemoryLayout<EventHotKeyID>.size, nil, &hk)
            // Only consume our own hot keys.
            guard status == noErr, hk.signature == HotKeys.signature else { return OSStatus(eventNotHandledErr) }
            DispatchQueue.main.async { HotKeys.shared.fire(hk.id) }
            return noErr
        }, 1, &spec, nil, nil)
        // Retry on the next registration if this failed, rather than silently never firing.
        handlerInstalled = status == noErr
        if status != noErr { log("InstallEventHandler failed: \(status)") }
    }
}
