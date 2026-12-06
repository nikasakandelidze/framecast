// Taken from Notch Prompter (~/notch-teleprompter). Changes for Framecast: the script comes from
// the web app (no script library or main window), `setScript` swaps text without losing your place,
// and `start` can override the countdown.
import AppKit
import SwiftUI
import Combine

struct NotchGeometry: Equatable {
    var hasNotch = false
    var notchWidth: CGFloat = 200
    /// Height of the hardware notch, or a small inset on screens without one.
    var topInset: CGFloat = 8

    static func of(_ screen: NSScreen) -> NotchGeometry {
        let top = screen.safeAreaInsets.top
        if top > 0, let l = screen.auxiliaryTopLeftArea, let r = screen.auxiliaryTopRightArea {
            return NotchGeometry(hasNotch: true,
                                 notchWidth: screen.frame.width - l.width - r.width,
                                 topInset: top)
        }
        return NotchGeometry(hasNotch: false, notchWidth: 200, topInset: 8)
    }
}

/// Drives the prompter: panel lifecycle, scrolling, countdown, cues.
final class PrompterController: ObservableObject {
    static let shared = PrompterController()

    static let earRadius: CGFloat = 10

    let settings = AppSettings.shared

    @Published private(set) var isActive = false
    @Published var isPaused = false
    @Published var isHovering = false
    @Published private(set) var countdown: Int?
    /// Scroll position lives in its own object so 120 Hz updates only redraw the
    /// scrolling text, not every view that watches the controller.
    let scroll = ScrollState()
    var offset: CGFloat {
        get { scroll.offset }
        set {
            guard newValue != scroll.offset else { return }
            scroll.offset = newValue
            updatePosition()
        }
    }
    @Published private(set) var reachedEnd = false
    @Published private(set) var expanded = false
    @Published private(set) var sections: [CueSection] = []
    @Published private(set) var geometry = NotchGeometry()
    @Published private(set) var isFloating = false
    @Published private(set) var currentCue = 0

    /// Re-evaluated on change so "End" / current cue stay right when the layout changes while paused
    /// (font size, width, a new script).
    var contentHeight: CGFloat = 0 { didSet { if contentHeight != oldValue { updatePosition() } } }
    var sectionOffsets: [Int: CGFloat] = [:] { didSet { if sectionOffsets != oldValue { updatePosition() } } }

    private var panel: PrompterPanel?
    private var timer: Timer?
    private var countdownTimer: Timer?
    private var lastTick: CFTimeInterval = 0
    private var startedAt: CFTimeInterval = 0
    private var cancellables = Set<AnyCancellable>()
    /// The last script sent by Framecast; ⌃⌥Space starts it when the prompter isn't showing.
    private(set) var lastText = ""

    private init() {
        // Live-apply size / mode / privacy changes while the prompter is showing.
        settings.objectWillChange
            .debounce(for: .milliseconds(30), scheduler: RunLoop.main)
            .sink { [weak self] in self?.settingsChanged() }
            .store(in: &cancellables)

        NotificationCenter.default.publisher(for: NSApplication.didChangeScreenParametersNotification)
            .sink { [weak self] _ in
                guard let self else { return }
                // A rebuild that found no display left us active without a panel: bring it back.
                if self.isActive && self.panel == nil { self.showPanel() } else { self.layoutPanel() }
            }
            .store(in: &cancellables)
    }

    // MARK: Derived state

    var speed: Double { settings.speed }

    var isEffectivelyPaused: Bool {
        isPaused || countdown != nil || (settings.pauseOnHover && isHovering)
    }

    var maxOffset: CGFloat { max(0, contentHeight - CGFloat(settings.fontSize) * 2.2) }


    // MARK: Lifecycle

    func startOrToggle() {
        if isActive {
            togglePause()
        } else if !lastText.isEmpty {
            start(text: lastText)
        }
    }

    /// Replaces the script. While showing, keeps the scroll position (clamped) instead of restarting.
    func setScript(_ text: String) {
        lastText = text
        guard isActive else { return }
        let parsed = CueSection.parse(text)
        guard parsed != sections else { return }
        sections = parsed
        offset = min(offset, maxOffset)
    }

    func start(text: String, countdown override: Int? = nil) {
        lastText = text
        countdownOverride = override
        let parsed = CueSection.parse(text)
        // Nothing readable (empty, whitespace, or only headings/dividers): same rule as Script.isEmpty.
        guard !parsed.allSatisfy({ $0.body.isEmpty }) else { NSSound.beep(); return }
        if !isActive {
            // Measurements come from the fresh panel's layout. While active, keep them: if the new
            // script lays out identically (e.g. "Restart" on the same script) the preferences never
            // change again, and zeroing contentHeight here would stop the prompter from ever scrolling.
            contentHeight = 0
            sectionOffsets = [:]
        }
        sections = parsed
        offset = 0
        currentCue = 0
        isPaused = false
        reachedEnd = false
        updatePosition()

        if isActive {
            beginCountdown()
            return
        }

        guard targetScreen() != nil else { NSSound.beep(); return }
        isActive = true
        showPanel()
        beginCountdown()
        startTimer()
    }

    func stop() {
        guard isActive else { return }
        timer?.invalidate(); timer = nil
        countdownTimer?.invalidate(); countdownTimer = nil
        countdown = nil
        withAnimation(.easeInOut(duration: 0.25)) { expanded = false }
        let closing = panel
        panel = nil
        // Release the autosave name now so a panel opened within the close delay can claim it.
        closing?.setFrameAutosaveName("")
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.28) {
            closing?.orderOut(nil)
            closing?.close()
        }
        isActive = false
        isHovering = false
    }

    /// Pause or resume explicitly (Framecast follows its recording's pause state).
    func setPaused(_ paused: Bool) {
        guard isActive else { return }
        if !paused, countdown != nil { return }
        if paused, countdown != nil { skipCountdown() }
        isPaused = paused
        lastTick = CACurrentMediaTime()
    }

    func togglePause() {
        guard isActive else { return }
        if countdown != nil { skipCountdown(); return }
        isPaused.toggle()
        lastTick = CACurrentMediaTime()
    }

    func restart() {
        guard isActive else { return }
        withAnimation(.easeInOut(duration: 0.35)) { offset = 0 }
        currentCue = 0
        isPaused = false
        beginCountdown()
    }

    func faster() { settings.speedIndex = min(settings.speedIndex + 1, AppSettings.speeds.count - 1) }
    func slower() { settings.speedIndex = max(settings.speedIndex - 1, 0) }

    func nextCue() { jump(to: min(currentCue + 1, sections.count - 1)) }
    func previousCue() {
        // If we're well into a section, go to its start first.
        let start = sectionOffsets[currentCue] ?? 0
        jump(to: offset - start > 30 ? currentCue : max(currentCue - 1, 0))
    }

    func jump(to index: Int) {
        guard isActive, let y = sectionOffsets[index] else { return }
        withAnimation(.easeInOut(duration: 0.35)) { offset = min(max(0, y), maxOffset) }
        currentCue = index
        lastTick = CACurrentMediaTime()
    }

    func manualScroll(by delta: CGFloat) {
        guard isActive else { return }
        offset = min(max(0, offset - delta), maxOffset)
    }

    // MARK: Countdown & timer

    private var countdownOverride: Int?

    private func beginCountdown() {
        countdownTimer?.invalidate()
        let seconds = countdownOverride ?? settings.countdownSeconds
        countdownOverride = nil
        guard seconds > 0 else { countdown = nil; startedAt = CACurrentMediaTime(); return }
        countdown = seconds
        // .common so the countdown keeps going while a menu (menu bar, section list) is tracking.
        let t = Timer(timeInterval: 1, repeats: true) { [weak self] t in
            guard let self else { t.invalidate(); return }
            if let c = self.countdown, c > 1 {
                self.countdown = c - 1
            } else {
                self.skipCountdown()
            }
        }
        RunLoop.main.add(t, forMode: .common)
        countdownTimer = t
    }

    private func skipCountdown() {
        countdownTimer?.invalidate(); countdownTimer = nil
        countdown = nil
        startedAt = CACurrentMediaTime()
        lastTick = startedAt
    }

    private func startTimer() {
        timer?.invalidate()
        lastTick = CACurrentMediaTime()
        let t = Timer(timeInterval: 1.0 / 120.0, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    private func tick() {
        let now = CACurrentMediaTime()
        let dt = min(now - lastTick, 0.1)
        lastTick = now

        guard !isEffectivelyPaused, contentHeight > 0 else { return }

        let next = min(offset + CGFloat(speed * dt), maxOffset)
        offset = next
    }

    /// Publishes cue / end-of-script changes only when they actually change.
    private func updatePosition() {
        let y = scroll.offset
        let idx = sectionOffsets.filter { $0.value <= y + 4 }.max { $0.value < $1.value }?.key ?? 0
        if idx != currentCue { currentCue = idx }
        let end = contentHeight > 0 && y >= maxOffset - 0.5
        if end != reachedEnd { reachedEnd = end }
    }

    // MARK: Panel

    /// The built-in display with the camera notch, if one is connected (lid open).
    private static var notchScreen: NSScreen? {
        NSScreen.screens.first { $0.safeAreaInsets.top > 0 && $0.auxiliaryTopLeftArea != nil }
    }

    /// nil only while no display is attached (e.g. mid-reconfiguration).
    private func targetScreen() -> NSScreen? {
        // Notch mode belongs under the camera, even when an external monitor is main or has the mouse.
        if settings.prompterMode == .notch, let s = Self.notchScreen { return s }
        let mouse = NSEvent.mouseLocation
        return NSScreen.screens.first { NSMouseInRect(mouse, $0.frame, false) } ?? NSScreen.main ?? NSScreen.screens.first
    }

    private func showPanel() {
        guard let screen = targetScreen() else { return }
        // A fresh panel gets no mouseEntered for a cursor already inside it, and the old panel's
        // mouseExited never comes once it's closed, so a stale `true` would pause-on-hover forever.
        isHovering = false
        geometry = NotchGeometry.of(screen)
        isFloating = settings.prompterMode == .floating

        let panel = PrompterPanel(controller: self, floating: isFloating)
        let root = PrompterRootView()
            .environmentObject(self)
            .environmentObject(settings)
            .environmentObject(scroll)
        let host = PrompterHostingView(rootView: AnyView(root))
        host.sizingOptions = []   // the panel's frame is ours, not SwiftUI's
        panel.contentView = host
        panel.installTracking()
        self.panel = panel
        layoutPanel(on: screen)
        panel.orderFrontRegardless()

        expanded = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { [weak self, weak panel] in
            // Stopped (or rebuilt) within the delay: don't leave `expanded` stuck on.
            guard let self, let panel, self.panel === panel else { return }
            withAnimation(.spring(response: 0.45, dampingFraction: 0.82)) { self.expanded = true }
        }
    }

    private func layoutPanel(on screen: NSScreen? = nil) {
        guard let panel else { return }
        // Notch mode follows the notch display (e.g. lid reopened); otherwise stay where we are.
        guard let screen = screen ?? (isFloating ? nil : Self.notchScreen) ?? panel.screen ?? targetScreen()
        else { return }
        geometry = NotchGeometry.of(screen)

        if isFloating {
            let restored = panel.setFrameUsingName(PrompterPanel.floatingAutosave)
            let frame = panel.frame
            // The saved frame may be on a monitor that's gone, or bigger/smaller than makes sense now.
            let home = NSScreen.screens.first { s in
                let overlap = s.visibleFrame.intersection(frame)
                return overlap.width >= 80 && overlap.height >= 40
            }
            let fits = home.map { frame.width <= $0.visibleFrame.width * 0.95
                && frame.height <= $0.visibleFrame.height * 0.95 } ?? false
            let tooSmall = frame.width < panel.minSize.width || frame.height < panel.minSize.height
            if !restored || !fits || tooSmall {
                let size = NSSize(width: 560, height: 260)
                let f = screen.visibleFrame
                panel.setFrame(NSRect(x: f.midX - size.width / 2, y: f.maxY - size.height - 40,
                                      width: size.width, height: size.height), display: true)
            }
            panel.setFrameAutosaveName(PrompterPanel.floatingAutosave)
        } else {
            let ear = Self.earRadius
            let width = min(max(CGFloat(settings.notchWidth), geometry.notchWidth + 80) + ear * 2,
                            screen.frame.width)
            let height = geometry.topInset + CGFloat(settings.notchHeight)
            let frame = NSRect(x: screen.frame.midX - width / 2,
                               y: screen.frame.maxY - height,
                               width: width, height: height)
            panel.setFrame(frame, display: true)
        }
    }

    private func settingsChanged() {
        guard isActive, let panel else { return }
        let wantsFloating = settings.prompterMode == .floating
        if wantsFloating != isFloating {
            // Rebuild the panel in the other style, keeping position in the script.
            let keepOffset = offset
            panel.orderOut(nil)
            panel.close()
            self.panel = nil
            showPanel()
            offset = keepOffset
        } else if !isFloating {
            layoutPanel()
        }
    }
}

final class ScrollState: ObservableObject {
    @Published var offset: CGFloat = 0
}
