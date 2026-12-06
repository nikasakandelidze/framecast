// Taken from Notch Prompter (~/notch-teleprompter) unchanged except where noted.
import SwiftUI

/// Black shape that grows out of the notch: concave "ears" at the top, rounded bottom corners.
struct NotchShape: Shape {
    var ear: CGFloat = PrompterController.earRadius
    var bottomRadius: CGFloat = 22

    func path(in rect: CGRect) -> Path {
        let w = rect.width, h = rect.height
        let br = min(bottomRadius, (w - 2 * ear) / 2, h / 2)
        var p = Path()
        p.move(to: CGPoint(x: 0, y: 0))
        p.addQuadCurve(to: CGPoint(x: ear, y: ear), control: CGPoint(x: ear, y: 0))
        p.addLine(to: CGPoint(x: ear, y: h - br))
        p.addQuadCurve(to: CGPoint(x: ear + br, y: h), control: CGPoint(x: ear, y: h))
        p.addLine(to: CGPoint(x: w - ear - br, y: h))
        p.addQuadCurve(to: CGPoint(x: w - ear, y: h - br), control: CGPoint(x: w - ear, y: h))
        p.addLine(to: CGPoint(x: w - ear, y: ear))
        p.addQuadCurve(to: CGPoint(x: w, y: 0), control: CGPoint(x: w - ear, y: 0))
        p.closeSubpath()
        return p
    }
}

struct PrompterRootView: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        if controller.isFloating { FloatingPrompterView() } else { NotchPrompterView() }
    }
}

struct NotchPrompterView: View {
    @EnvironmentObject var controller: PrompterController

    var body: some View {
        GeometryReader { geo in
            let ear = PrompterController.earRadius
            let g = controller.geometry
            let collapsedW = g.notchWidth + ear * 2
            let collapsedH = max(g.topInset, 6)
            let w = controller.expanded ? geo.size.width : collapsedW
            let h = controller.expanded ? geo.size.height : collapsedH

            ZStack(alignment: .top) {
                NotchShape().fill(Color.black)
                if controller.expanded {
                    PrompterContent(topInset: g.topInset)
                        .padding(.horizontal, ear + 20)
                        .padding(.bottom, 10)
                        .transition(.opacity)
                }
            }
            .frame(width: w, height: h)
            .clipShape(NotchShape())
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
        .ignoresSafeArea()
    }
}

struct FloatingPrompterView: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        ZStack(alignment: .top) {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color.black.opacity(settings.floatingOpacity))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.08)))
            VStack(spacing: 0) {
                ZStack {
                    WindowDragArea()
                    Capsule().fill(Color.white.opacity(controller.isHovering ? 0.35 : 0.12))
                        .frame(width: 36, height: 4)
                        .allowsHitTesting(false)
                }
                .frame(height: 18)
                PrompterContent(topInset: 4)
                    .padding(.horizontal, 22)
                    .padding(.bottom, 10)
            }
        }
        .opacity(controller.expanded ? 1 : 0)
        .scaleEffect(controller.expanded ? 1 : 0.96)
    }
}

// MARK: - Shared content

private struct SectionOffsetKey: PreferenceKey {
    static var defaultValue: [Int: CGFloat] = [:]
    static func reduce(value: inout [Int: CGFloat], nextValue: () -> [Int: CGFloat]) {
        value.merge(nextValue()) { $1 }
    }
}

private struct ContentHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

struct PrompterContent: View {
    let topInset: CGFloat
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        VStack(spacing: 0) {
            Color.clear
                .frame(height: 4)
                .padding(.top, max(topInset, 2))
            ZStack {
                ScriptScroller()
                    .mask(LinearGradient(stops: [
                        .init(color: .clear, location: 0),
                        .init(color: .black, location: 0.06),
                        .init(color: .black, location: 0.78),
                        .init(color: .clear, location: 1),
                    ], startPoint: .top, endPoint: .bottom))
                    .opacity(controller.countdown == nil ? 1 : 0.25)

                if let c = controller.countdown {
                    Text("\(c)")
                        .font(.system(size: 64, weight: .bold, design: .rounded))
                        .foregroundStyle(settings.accentColor)
                        .contentTransition(.numericText(countsDown: true))
                        .animation(.snappy, value: c)
                }

                VStack {
                    StatusRow()
                    Spacer()
                    ProgressLine()
                    if controller.isHovering || controller.isPaused {
                        ControlBar().transition(.move(edge: .bottom).combined(with: .opacity))
                    }
                }
                .animation(.easeOut(duration: 0.18), value: controller.isHovering)
                .animation(.easeOut(duration: 0.18), value: controller.isPaused)
            }
        }
    }
}

struct ScriptScroller: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        GeometryReader { geo in
            let fs = CGFloat(settings.fontSize)
            let hAlign: HorizontalAlignment = settings.centerText ? .center : .leading
            let fAlign: Alignment = settings.centerText ? .center : .leading

            VStack(alignment: hAlign, spacing: fs * 0.9) {
                ForEach(controller.sections) { s in
                    VStack(alignment: hAlign, spacing: 6) {
                        if let t = s.title, !t.isEmpty {
                            Text(t.uppercased())
                                .font(.system(size: max(fs * 0.55, 11), weight: .bold))
                                .tracking(1.2)
                                .foregroundStyle(settings.accentColor.opacity(0.9))
                        }
                        if !s.body.isEmpty {
                            Text(s.body)
                                .font(.system(size: fs, weight: .medium))
                                .lineSpacing(CGFloat(settings.lineSpacing))
                                .foregroundStyle(settings.textColor)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: fAlign)
                    // Arabic / Hebrew sections read from the right edge.
                    .environment(\.layoutDirection, s.isRightToLeft ? .rightToLeft : .leftToRight)
                    .background(GeometryReader { g in
                        Color.clear.preference(key: SectionOffsetKey.self,
                                               value: [s.id: g.frame(in: .named("prompterContent")).minY])
                    })
                }
                HStack(spacing: 8) {
                    Capsule().frame(width: 24, height: 2)
                    Text("END").font(.system(size: 11, weight: .bold)).tracking(2)
                    Capsule().frame(width: 24, height: 2)
                }
                .foregroundStyle(Color.white.opacity(0.35))
                .frame(maxWidth: .infinity)
                .padding(.top, 4)
            }
            .multilineTextAlignment(settings.centerText ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(width: geo.size.width)
            .coordinateSpace(name: "prompterContent")
            .background(GeometryReader { g in
                Color.clear.preference(key: ContentHeightKey.self, value: g.size.height)
            })
            .padding(.top, 6)
            .modifier(ScrollOffset())
            .frame(width: geo.size.width, height: geo.size.height, alignment: .top)
            .clipped()
            .scaleEffect(x: settings.mirror ? -1 : 1, y: 1)
            .onPreferenceChange(SectionOffsetKey.self) { controller.sectionOffsets = $0 }
            .onPreferenceChange(ContentHeightKey.self) { controller.contentHeight = $0 }
        }
    }
}

/// Applies the scroll offset. Only this modifier watches the 120 Hz offset, so the script's
/// text views aren't rebuilt every frame (matters for long scripts).
private struct ScrollOffset: ViewModifier {
    @EnvironmentObject var scroll: ScrollState
    func body(content: Content) -> some View { content.offset(y: -scroll.offset) }
}

struct StatusRow: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        HStack(spacing: 6) {
            Spacer()
            if controller.isPaused && controller.countdown == nil {
                pill("Paused", symbol: "pause.fill", color: .white)
            } else if controller.reachedEnd {
                pill("End", symbol: "flag.checkered", color: .white)
            }
        }
        .padding(.top, 2)
    }

    private func pill(_ text: String, symbol: String, color: Color) -> some View {
        Label(text, systemImage: symbol)
            .font(.system(size: 10, weight: .semibold))
            .lineLimit(1)
            .foregroundStyle(color)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Color.white.opacity(0.12), in: Capsule())
    }
}

struct ControlBar: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        HStack(spacing: 14) {
            Menu {
                ForEach(controller.sections) { s in
                    Button {
                        controller.jump(to: s.id)
                    } label: {
                        if s.id == controller.currentCue {
                            Label(s.menuTitle, systemImage: "checkmark")
                        } else {
                            Text(s.menuTitle)
                        }
                    }
                }
            } label: {
                Image(systemName: "list.bullet")
                    .accessibilityLabel("Jump to section")
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .help("Jump to section")

            iconButton("backward.end.fill", help: "Back to start (⌃⌥R)") { controller.restart() }
            iconButton("minus", help: "Slower (⌃⌥↓)") { controller.slower() }
            iconButton(controller.isPaused ? "play.fill" : "pause.fill",
                       help: "Pause / resume (⌃⌥Space)") { controller.togglePause() }
            iconButton("plus", help: "Faster (⌃⌥↑)") { controller.faster() }

            VStack(spacing: 0) {
                Text("\(settings.speedLevel)")
                    .font(.system(size: 11, weight: .semibold).monospacedDigit())
                    .foregroundStyle(.white.opacity(0.85))
                TimeRemaining()
            }
            .frame(minWidth: 30)
            .help("Speed level and time left")

            iconButton("stop.fill", help: "Stop (⌃⌥Esc)", tint: Color(red: 1, green: 0.4, blue: 0.4)) {
                controller.stop()
            }
        }
        .buttonStyle(.plain)
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.vertical, 7)
        .background(Color(white: 0.16), in: Capsule())
        .overlay(Capsule().strokeBorder(Color.white.opacity(0.08)))
        .padding(.bottom, 2)
    }

    private func iconButton(_ symbol: String, help: String, tint: Color = .white,
                            action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).foregroundStyle(tint).frame(width: 18, height: 18).contentShape(Rectangle())
        }
        .help(help)
        .accessibilityLabel(help.components(separatedBy: " (").first ?? help)
    }
}

/// Thin line along the bottom showing how far through the script you are.
struct ProgressLine: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var scroll: ScrollState
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        let progress = controller.maxOffset > 0 ? min(max(scroll.offset / controller.maxOffset, 0), 1) : 0
        GeometryReader { geo in
            Capsule()
                .fill(settings.accentColor.opacity(0.75))
                .frame(width: max(geo.size.width * progress, progress > 0 ? 2 : 0), height: 2)
        }
        .frame(height: 2)
        .background(Capsule().fill(Color.white.opacity(0.07)))
        .opacity(controller.isHovering || controller.isPaused ? 0 : 1)
        .accessibilityHidden(true)
    }
}

/// Time left at the current speed, e.g. "1:24".
struct TimeRemaining: View {
    @EnvironmentObject var controller: PrompterController
    @EnvironmentObject var scroll: ScrollState
    @EnvironmentObject var settings: AppSettings

    var body: some View {
        let seconds = Int(max(controller.maxOffset - scroll.offset, 0) / CGFloat(max(settings.speed, 1)))
        Text(String(format: "%d:%02d", seconds / 60, seconds % 60))
            .font(.system(size: 9, weight: .medium).monospacedDigit())
            .foregroundStyle(.white.opacity(0.5))
    }
}

private extension CueSection {
    /// Whether the section's text is in a right-to-left script, judged by its dominant language.
    var isRightToLeft: Bool {
        let sample = String(body.prefix(400))
        guard let lang = CFStringTokenizerCopyBestStringLanguage(sample as CFString,
                                                                 CFRange(location: 0, length: (sample as NSString).length))
        else { return false }
        return Locale.Language(identifier: lang as String).characterDirection == .rightToLeft
    }
}
