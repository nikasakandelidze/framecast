// Prompter settings. Same fields and ranges as Notch Prompter's AppSettings, but Framecast's web
// app owns them: it sends them over stdin (see main.swift) and nothing is stored here.
import SwiftUI
import AppKit

enum PrompterMode: String, CaseIterable, Identifiable {
    case notch, floating
    var id: String { rawValue }
}

final class AppSettings: ObservableObject {
    static let shared = AppSettings()

    /// Stepped speeds in points per second.
    static let speeds: [Double] = [4, 8, 12, 16, 20, 25, 30, 36, 44, 52, 62, 75, 90, 110, 130]

    @Published var prompterMode: PrompterMode = .notch
    @Published var speedIndex: Int = 5 {
        didSet {
            let clamped = min(max(speedIndex, 0), Self.speeds.count - 1)
            if clamped != speedIndex { speedIndex = clamped }
        }
    }
    @Published var fontSize: Double = 22
    @Published var lineSpacing: Double = 6
    @Published var textColorHex = "FFFFFF"
    @Published var accentColorHex = "5AC8FA"
    @Published var centerText = false
    @Published var mirror = false
    @Published var notchWidth: Double = 460
    @Published var notchHeight: Double = 150
    @Published var floatingOpacity: Double = 0.88
    @Published var countdownSeconds = 3
    @Published var pauseOnHover = true

    var speed: Double { Self.speeds[min(max(speedIndex, 0), Self.speeds.count - 1)] }
    var speedLevel: Int { speedIndex + 1 }
    var textColor: Color { Color(hex: textColorHex) }
    var accentColor: Color { Color(hex: accentColorHex) }

    /// Applies the fields present in `j`, clamped to the ranges Notch Prompter's UI offers.
    func apply(_ j: [String: Any]) {
        func num(_ k: String, _ r: ClosedRange<Double>) -> Double? {
            (j[k] as? NSNumber).map { min(max($0.doubleValue, r.lowerBound), r.upperBound) }
        }
        if let m = (j["mode"] as? String).flatMap(PrompterMode.init(rawValue:)), m != prompterMode { prompterMode = m }
        if let v = num("speedLevel", 1...15) { let i = Int(v) - 1; if i != speedIndex { speedIndex = i } }
        if let v = num("fontSize", 12...56), v != fontSize { fontSize = v }
        if let v = num("lineSpacing", 0...24), v != lineSpacing { lineSpacing = v }
        if let v = Self.validHex(j["textColor"] as? String), v != textColorHex { textColorHex = v }
        if let v = Self.validHex(j["accentColor"] as? String), v != accentColorHex { accentColorHex = v }
        if let v = j["centerText"] as? Bool, v != centerText { centerText = v }
        if let v = j["mirror"] as? Bool, v != mirror { mirror = v }
        if let v = num("notchWidth", 300...900), v != notchWidth { notchWidth = v }
        if let v = num("notchHeight", 80...420), v != notchHeight { notchHeight = v }
        if let v = num("floatingOpacity", 0.4...1), v != floatingOpacity { floatingOpacity = v }
        if let v = num("countdown", 0...10), Int(v) != countdownSeconds { countdownSeconds = Int(v) }
        if let v = j["pauseOnHover"] as? Bool, v != pauseOnHover { pauseOnHover = v }
    }

    /// The six-digit hex form of `hex`, or nil when it isn't a color.
    static func validHex(_ hex: String?) -> String? {
        guard var s = hex?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() else { return nil }
        if s.hasPrefix("#") { s.removeFirst() }
        if s.count == 3 { s = s.map { "\($0)\($0)" }.joined() }
        guard s.count == 6, s.allSatisfy(\.isHexDigit) else { return nil }
        return s
    }
}

extension Color {
    init(hex: String) {
        let s = AppSettings.validHex(hex) ?? "FFFFFF"
        var v: UInt64 = 0
        Scanner(string: s).scanHexInt64(&v)
        self.init(.sRGB, red: Double((v >> 16) & 0xFF) / 255, green: Double((v >> 8) & 0xFF) / 255,
                  blue: Double(v & 0xFF) / 255, opacity: 1)
    }
}
