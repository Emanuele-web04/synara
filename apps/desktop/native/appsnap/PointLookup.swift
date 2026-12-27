import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct PointHit {
    let window: PointWindow
    let point: CGPoint
    let elements: [AXUIElement]
    let chain: [PointNode]
    let levels: [Int]

    func frame(at level: Int) -> CGRect {
        levels.indices.contains(level)
            ? chain[levels[level]].frame.intersection(window.bounds)
            : window.bounds
    }
}

struct PointedContent {
    var text: String?
    var pageAddress: String?
    var linkAddress: String?
}

/// Every call can block on the app that owns the element: stay off the main thread.
enum PointLookup {
    private static let messagingTimeout: Float = 0.25
    private static let maximumHops = 14
    private static let maximumTextLength = 1_500
    private static let maximumElementsRead = 160

    static func hit(at point: CGPoint) -> PointHit? {
        guard let window = pointWindow(under: point) else { return nil }
        let bare = PointHit(window: window, point: point, elements: [], chain: [], levels: [])
        guard !window.isPrivate, AXIsProcessTrusted() else { return bare }
        let app = AXUIElementCreateApplication(window.processIdentifier)
        var found: AXUIElement?
        guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &found) == .success,
              found != nil
        else { return bare }

        var elements: [AXUIElement] = []
        var chain: [PointNode] = []
        var current = found
        while let element = current, chain.count < maximumHops {
            guard let role = string(element, kAXRoleAttribute),
                  role != kAXWindowRole, role != kAXApplicationRole
            else { break }
            if let frame = frame(element) {
                elements.append(element)
                chain.append(PointNode(role: role, frame: frame))
            }
            current = self.element(element, kAXParentAttribute)
        }
        return PointHit(
            window: window, point: point, elements: elements, chain: chain,
            levels: PointTarget.levels(chain, at: point, in: window.bounds)
        )
    }

    static func content(of hit: PointHit, level: Int?) -> PointedContent {
        var content = PointedContent()
        content.pageAddress = pageAddress(of: hit)
        guard let level, hit.levels.indices.contains(level) else { return content }
        let index = hit.levels[level]
        var words: [String] = []
        var links: [String] = []
        read(hit.elements[index], words: &words, links: &links)
        // A word picked inside a link is that link.
        let around = hit.elements[index...].prefix(3).compactMap { address($0) }
        content.linkAddress = around.first ?? PointTarget.ownLink(among: links, page: content.pageAddress)
        if content.linkAddress == content.pageAddress { content.linkAddress = nil }
        let text = words.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
        content.text = text.isEmpty ? nil : String(text.prefix(maximumTextLength))
        return content
    }

    /// Set on the system-wide element it holds for every element this process reads.
    static func limitWaiting() {
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), messagingTimeout)
    }

    /// Chromium hides its contents until an assistive app asks (trick from openclicky, MIT).
    /// Synara's own page is left out: building that tree slows a streaming chat.
    static func wakeWebApps(excluding ownProcess: pid_t) {
        guard AXIsProcessTrusted() else { return }
        for app in NSWorkspace.shared.runningApplications
        where app.activationPolicy == .regular && app.processIdentifier != ownProcess
            && !privatePointBundleIdentifiers.contains(app.bundleIdentifier ?? "") && drawsWithChromium(app) {
            let element = AXUIElementCreateApplication(app.processIdentifier)
            // Chromium acts on these and answers with an error, so there is nothing to check.
            AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue)
            AXUIElementSetAttributeValue(element, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        }
    }

    private static func drawsWithChromium(_ app: NSRunningApplication) -> Bool {
        guard let frameworks = app.bundleURL?.appendingPathComponent("Contents/Frameworks") else { return false }
        let files = FileManager.default
        func holdsRenderer(_ directory: URL) -> Bool {
            (try? files.contentsOfDirectory(atPath: directory.path))?
                .contains { $0.hasSuffix("Helper (Renderer).app") } ?? false
        }
        if holdsRenderer(frameworks) { return true }
        let bundles = (try? files.contentsOfDirectory(atPath: frameworks.path)) ?? []
        return bundles.contains { name in
            name.hasSuffix(" Framework.framework")
                && holdsRenderer(frameworks.appendingPathComponent("\(name)/Versions/Current/Helpers"))
        }
    }

    private static func read(_ root: AXUIElement, words: inout [String], links: inout [String]) {
        var stack = [root]
        var seen = 0
        while let element = stack.popLast(), seen < maximumElementsRead {
            seen += 1
            guard string(element, kAXSubroleAttribute) != kAXSecureTextFieldSubrole else { continue }
            if let link = address(element) { links.append(link) }
            let children = (value(element, kAXChildrenAttribute) as? [AXUIElement]) ?? []
            if children.isEmpty {
                // A text area's value is its whole document, not what is under the pointer.
                let own = string(element, kAXRoleAttribute) == kAXTextAreaRole
                    ? nil : string(element, kAXValueAttribute)
                let text = [own, string(element, kAXTitleAttribute), string(element, kAXDescriptionAttribute)]
                    .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .first { !$0.isEmpty }
                if let text, words.last != text { words.append(text) }
            }
            stack.append(contentsOf: children.reversed())
        }
    }

    private static func pageAddress(of hit: PointHit) -> String? {
        for (index, node) in hit.chain.enumerated().reversed() where node.role == "AXWebArea" {
            if let address = address(hit.elements[index]) { return address }
        }
        guard let window = hit.elements.first.flatMap({ element($0, kAXWindowAttribute) }) else { return nil }
        return PointTarget.address(string(window, kAXDocumentAttribute))
    }

    private static func address(_ element: AXUIElement) -> String? {
        PointTarget.address((value(element, kAXURLAttribute) as? URL)?.absoluteString)
    }

    private static func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
    }

    private static func string(_ element: AXUIElement, _ attribute: String) -> String? {
        value(element, attribute) as? String
    }

    private static func element(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let value = value(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return unsafeDowncast(value as AnyObject, to: AXUIElement.self)
    }

    private static func frame(_ element: AXUIElement) -> CGRect? {
        func read<T>(_ attribute: String, _ type: AXValueType, into result: inout T) -> Bool {
            guard let value = value(element, attribute), CFGetTypeID(value) == AXValueGetTypeID() else { return false }
            return AXValueGetValue(unsafeDowncast(value as AnyObject, to: AXValue.self), type, &result)
        }
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard read(kAXPositionAttribute, .cgPoint, into: &origin), read(kAXSizeAttribute, .cgSize, into: &size),
              size.width > 0, size.height > 0
        else { return nil }
        return CGRect(origin: origin, size: size)
    }
}
