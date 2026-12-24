import CoreGraphics
import Foundation

/// Frames are in global CoreGraphics points (top-left origin).
struct PointNode: Equatable {
    let role: String
    let frame: CGRect
}

enum PointTarget {
    /// Words and icons say little alone; the block around them is what people point at.
    private static let fragments: Set<String> = ["AXStaticText", "AXImage"]
    /// Past this share of the window an element is the window, not a thing in it.
    private static let maximumWindowShare: CGFloat = 0.6
    private static let maximumAddressLength = 2_048

    static func levels(_ chain: [PointNode], at point: CGPoint, in window: CGRect) -> [Int] {
        let limit = window.width * window.height * maximumWindowShare
        var levels: [Int] = []
        var last: CGRect?
        for (index, node) in chain.enumerated() {
            let visible = node.frame.intersection(window)
            guard !visible.isNull, visible.contains(point) else { continue }
            if visible.width * visible.height > limit { break }
            if visible == last {
                // The outer of two equal frames is the block; the inner is its only word.
                levels[levels.count - 1] = index
            } else {
                levels.append(index)
            }
            last = visible
        }
        return levels
    }

    static func firstLevel(_ levels: [Int], of chain: [PointNode]) -> Int {
        levels.firstIndex { !fragments.contains(chain[$0].role) } ?? 0
    }

    static func address(_ raw: String?) -> String? {
        guard let raw, raw.utf16.count <= maximumAddressLength,
              var parts = URLComponents(string: raw),
              let scheme = parts.scheme?.lowercased(), ["http", "https", "file"].contains(scheme)
        else { return nil }
        parts.user = nil
        parts.password = nil
        return parts.string
    }

    /// Links to other sites are things a block mentions; a Slack message's own link is on its time.
    static func ownLink(among links: [String], page: String?) -> String? {
        guard let page = address(page).flatMap(URLComponents.init(string:)), let host = page.host else { return nil }
        let own = links.compactMap(address).compactMap(URLComponents.init(string:)).filter {
            guard let other = $0.host, site(other) == site(host) else { return false }
            return $0.path != page.path && $0.path.split(separator: "/").count >= 2
        }
        let message = own.first { $0.path.range(of: #"^/archives/[A-Z0-9]+/p\d+$"#, options: .regularExpression) != nil }
        return (message ?? own.first)?.string
    }

    /// `acme.slack.com` and `app.slack.com` are one site; `a.co.uk` and `b.co.uk` are not.
    private static func site(_ host: String) -> String {
        let labels = host.lowercased().split(separator: ".")
        guard labels.count > 2 else { return host.lowercased() }
        let shared = labels[labels.count - 1].count == 2 && labels[labels.count - 2].count <= 3 ? 3 : 2
        return labels.suffix(shared).joined(separator: ".")
    }
}
