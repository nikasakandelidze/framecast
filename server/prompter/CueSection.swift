// Taken from Notch Prompter (~/notch-teleprompter/Sources/Model/Script.swift), unchanged.
import Foundation

/// A section of a script the prompter can jump to ("cue").
/// Sections start at Markdown-style headings (`# Intro`) or divider lines (`---`).
struct CueSection: Identifiable, Equatable {
    let id: Int
    let title: String?
    let body: String

    var menuTitle: String {
        if let title, !title.isEmpty { return title }
        let snippet = body.replacingOccurrences(of: "\n", with: " ").prefix(40)
        return snippet.isEmpty ? "Section \(id + 1)" : String(snippet) + (body.count > 40 ? "…" : "")
    }

    static func isDivider(_ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.count >= 3, let c = t.first, "-*=_".contains(c) else { return false }
        return t.allSatisfy { $0 == c }
    }

    /// The heading text when `line` is a Markdown heading (`# Title`, `## Title`, a lone `#`),
    /// nil otherwise. `#hashtag` or `#1` is ordinary text, as in Markdown.
    static func headingTitle(_ line: String) -> String? {
        let t = line.trimmingCharacters(in: .whitespaces)
        guard t.hasPrefix("#") else { return nil }
        let rest = t.drop { $0 == "#" }
        guard rest.first.map({ $0.isWhitespace }) ?? true else { return nil }
        return rest.trimmingCharacters(in: .whitespaces)
    }

    static func parse(_ text: String) -> [CueSection] {
        var result: [CueSection] = []
        var title: String? = nil
        var lines: [Substring] = []

        func flush() {
            let body = lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !body.isEmpty || (title?.isEmpty == false) {
                result.append(CueSection(id: result.count, title: title, body: body))
            }
            lines = []
            title = nil
        }

        // Splitting on Character newlines keeps "\r\n" as one line break.
        for raw in text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            let line = String(raw)
            if let heading = headingTitle(line) {
                flush()
                title = heading
            } else if isDivider(line) {
                flush()
            } else {
                lines.append(raw)
            }
        }
        flush()
        return result
    }
}
