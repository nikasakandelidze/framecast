// Taken from Notch Prompter (~/notch-teleprompter) unchanged except where noted.
import AppKit
import SwiftUI

/// Borderless, non-activating panel that floats above everything (including full-screen apps)
/// on every Space, and can be hidden from screen capture.
final class PrompterPanel: NSPanel {
    static let floatingAutosave = "NotchPrompterFloatingFrame"

    private weak var controller: PrompterController?

    init(controller: PrompterController, floating: Bool) {
        self.controller = controller
        var style: NSWindow.StyleMask = [.borderless, .nonactivatingPanel]
        if floating { style.insert(.resizable) }
        super.init(contentRect: NSRect(x: 0, y: 0, width: 400, height: 200),
                   styleMask: style, backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = floating
        level = .statusBar
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        becomesKeyOnlyIfNeeded = true
        isMovable = floating
        minSize = NSSize(width: 280, height: 130)
        animationBehavior = .none
        // Always excluded from screenshots, screen recording and screen sharing, including Framecast's own.
        sharingType = .none
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func installTracking() {
        guard let view = contentView else { return }
        let area = NSTrackingArea(rect: .zero,
                                  options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                  owner: self, userInfo: nil)
        view.addTrackingArea(area)
    }

    override func mouseEntered(with event: NSEvent) { controller?.isHovering = true }
    override func mouseExited(with event: NSEvent) { controller?.isHovering = false }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .scrollWheel {
            let dy = event.hasPreciseScrollingDeltas ? event.scrollingDeltaY : event.scrollingDeltaY * 12
            controller?.manualScroll(by: dy)
            return
        }
        super.sendEvent(event)
    }
}

/// Lets clicks land on buttons even though the panel never becomes key.
final class PrompterHostingView: NSHostingView<AnyView> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// An invisible strip that drags its window (used as the floating window's grip).
struct WindowDragArea: NSViewRepresentable {
    final class DragView: NSView {
        override func mouseDown(with event: NSEvent) { window?.performDrag(with: event) }
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    }
    func makeNSView(context: Context) -> NSView { DragView() }
    func updateNSView(_ nsView: NSView, context: Context) {}
}
