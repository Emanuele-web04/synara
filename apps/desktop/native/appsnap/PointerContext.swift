import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

private let elementTextLimit = 600
private let selectedTextLimit = 4_000
private let maximumParentHops = 4
private let accessibilityMessagingTimeoutSeconds: Float = 0.25
/// An outline covering most of the window would just frame the whole capture,
/// so larger elements get only the pointer dot.
private let maximumOutlinedWindowShare: CGFloat = 0.9
private let markerBlue = CGColor(srgbRed: 0.23, green: 0.51, blue: 0.96, alpha: 1)
private let markerWhite = CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)

/// The accessibility element under the pointer. `frame` is in global
/// CoreGraphics coordinates (top-left origin, points).
struct PointerElement {
    let role: String?
    let text: String
    let frame: CGRect?
}

/// What a `point` request was aimed at. Every rect and point is in global
/// CoreGraphics coordinates (top-left origin of the primary display, points).
struct PointContext {
    let screenPoint: CGPoint
    let windowBounds: CGRect
    let element: PointerElement?
    let selectedText: String?
    let selection: ScreenSelection?

    var windowRelativePointer: CGPoint {
        CGPoint(x: screenPoint.x - windowBounds.minX, y: screenPoint.y - windowBounds.minY)
    }

    /// The element frame clipped to the captured window, relative to its
    /// top-left corner. Nil when unknown or not visible in the window.
    var windowRelativeElementFrame: CGRect? {
        guard let frame = element?.frame else { return nil }
        let clipped = frame.intersection(windowBounds)
        guard !clipped.isNull, clipped.width >= 1, clipped.height >= 1 else { return nil }
        return clipped.offsetBy(dx: -windowBounds.minX, dy: -windowBounds.minY)
    }

    /// The element frame worth outlining in the screenshot.
    var outlinedElementFrame: CGRect? {
        guard let frame = windowRelativeElementFrame else { return nil }
        let windowArea = windowBounds.width * windowBounds.height
        return frame.width * frame.height < windowArea * maximumOutlinedWindowShare ? frame : nil
    }

    /// The region the capture flash highlights, in global coordinates.
    var feedbackBounds: CGRect {
        selection?.mark?.bounds
            ?? windowRelativeElementFrame?.offsetBy(dx: windowBounds.minX, dy: windowBounds.minY)
            ?? windowBounds
    }

    /// The `pointer` object of the `captured` event.
    func payload() -> [String: Any] {
        let pointer = windowRelativePointer
        var payload: [String: Any] = [
            "x": jsonNumber(pointer.x),
            "y": jsonNumber(pointer.y),
            "windowWidth": jsonNumber(windowBounds.width),
            "windowHeight": jsonNumber(windowBounds.height),
            "screenX": jsonNumber(screenPoint.x),
            "screenY": jsonNumber(screenPoint.y),
        ]
        if let mark = selection?.mark {
            switch mark {
            case .crop: payload["selection"] = "crop"
            case .lasso: payload["selection"] = "lasso"
            }
        }
        if let element {
            var elementPayload: [String: Any] = ["text": element.text]
            if let role = element.role {
                elementPayload["role"] = role
            }
            if let frame = windowRelativeElementFrame {
                elementPayload["x"] = jsonNumber(frame.minX)
                elementPayload["y"] = jsonNumber(frame.minY)
                elementPayload["width"] = jsonNumber(frame.width)
                elementPayload["height"] = jsonNumber(frame.height)
            }
            payload["element"] = elementPayload
        }
        if let selectedText {
            payload["selectedText"] = selectedText
        }
        return payload
    }
}

/// Rounds to one decimal and never yields NaN, infinity or negative zero.
/// NSDecimalNumber keeps JSONSerialization from printing binary noise such
/// as 12.300000000000001.
func jsonNumber(_ value: CGFloat) -> NSDecimalNumber {
    guard value.isFinite else { return 0 }
    let rounded = (Double(value) * 10).rounded() / 10
    return NSDecimalNumber(string: String(format: "%.1f", rounded == 0 ? 0 : rounded))
}

/// AppKit's global space has its origin at the primary display's bottom-left;
/// CoreGraphics uses that display's top-left. Both span every display, so one
/// flip around the primary display's height converts a point on any display.
func cgGlobalPoint(fromAppKit point: CGPoint, primaryScreenHeight: CGFloat) -> CGPoint {
    CGPoint(x: point.x, y: primaryScreenHeight - point.y)
}

func currentPointerLocation() -> CGPoint {
    dispatchPrecondition(condition: .onQueue(.main))
    let primaryScreenHeight = NSScreen.screens.first?.frame.height
        ?? CGDisplayBounds(CGMainDisplayID()).height
    return cgGlobalPoint(fromAppKit: NSEvent.mouseLocation, primaryScreenHeight: primaryScreenHeight)
}

/// Trims, optionally collapses whitespace runs to single spaces, and caps the
/// result at `limit` characters including a trailing ellipsis.
func normalizedHumanText(_ raw: String, limit: Int, collapsesWhitespace: Bool = true) -> String? {
    let text = collapsesWhitespace
        ? raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        : raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return nil }
    guard text.count > limit else { return text }
    return String(text.prefix(max(0, limit - 1))) + "…"
}

/// Reads AX attributes defensively. The first timeout marks the target app as
/// unresponsive and stops further reads, so one hung app costs at most one
/// messaging timeout per call already in flight.
private final class AccessibilityReader {
    private(set) var timedOut = false
    /// All reads for one point share about a second, however slowly the app answers each.
    private let deadline = Date().addingTimeInterval(1)

    func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
        if Date() > deadline {
            timedOut = true
        }
        guard !timedOut else { return nil }
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
        if error == .cannotComplete {
            timedOut = true
        }
        return error == .success ? value : nil
    }

    func string(_ element: AXUIElement, _ attribute: String) -> String? {
        guard let value = value(element, attribute), CFGetTypeID(value) == CFStringGetTypeID() else {
            return nil
        }
        return value as? String
    }

    func element(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
        guard let value = value(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return unsafeDowncast(value as AnyObject, to: AXUIElement.self)
    }

    private func axValue(_ element: AXUIElement, _ attribute: String, _ type: AXValueType) -> AXValue? {
        guard let value = value(element, attribute), CFGetTypeID(value) == AXValueGetTypeID() else {
            return nil
        }
        let axValue = unsafeDowncast(value as AnyObject, to: AXValue.self)
        return AXValueGetType(axValue) == type ? axValue : nil
    }

    func frame(_ element: AXUIElement) -> CGRect? {
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard let originValue = axValue(element, kAXPositionAttribute, .cgPoint),
              AXValueGetValue(originValue, .cgPoint, &origin),
              let sizeValue = axValue(element, kAXSizeAttribute, .cgSize),
              AXValueGetValue(sizeValue, .cgSize, &size),
              origin.x.isFinite, origin.y.isFinite, size.width.isFinite, size.height.isFinite,
              size.width > 0, size.height > 0
        else {
            return nil
        }
        return CGRect(origin: origin, size: size)
    }

    func isSecureTextField(_ element: AXUIElement) -> Bool {
        string(element, kAXSubroleAttribute) == kAXSecureTextFieldSubrole
    }

    /// Human text for one element: its string value (never for password
    /// fields or whole documents), then its title, then its description.
    func text(_ element: AXUIElement) -> String? {
        // A text area's value is its whole document, not what is under the pointer.
        if string(element, kAXRoleAttribute) != kAXTextAreaRole,
           !isSecureTextField(element),
           let text = string(element, kAXValueAttribute).flatMap({ normalizedHumanText($0, limit: elementTextLimit) }) {
            return text
        }
        for attribute in [kAXTitleAttribute, kAXDescriptionAttribute] {
            if let text = string(element, attribute).flatMap({ normalizedHumanText($0, limit: elementTextLimit) }) {
                return text
            }
        }
        return nil
    }

    /// Walks from the hit element up to `maximumParentHops` ancestors until one
    /// has readable text, and describes that element. Stops at the window: its
    /// title is already `sourceWindowTitle` and says nothing about the target.
    func describe(_ hit: AXUIElement) -> PointerElement? {
        var current: AXUIElement? = hit
        var hops = 0
        while let element = current, !timedOut {
            let role = string(element, kAXRoleAttribute)
            if role == kAXWindowRole || role == kAXApplicationRole {
                break
            }
            if let text = text(element) {
                let roleLabel = string(element, kAXRoleDescriptionAttribute).flatMap { normalizedHumanText($0, limit: 80) }
                    ?? role.flatMap { normalizedHumanText($0, limit: 80) }
                return PointerElement(role: roleLabel, text: text, frame: frame(element))
            }
            guard hops < maximumParentHops else { break }
            hops += 1
            current = self.element(element, kAXParentAttribute)
        }
        return nil
    }

    /// The selection the pointer is on: the hit element's or its nearest
    /// ancestor's selected text (a web page, a text view), never a field that
    /// merely has focus elsewhere in the app, such as a browser's address bar.
    func selectedText(around hit: AXUIElement) -> String? {
        var current: AXUIElement? = hit
        var hops = 0
        while let element = current, !timedOut {
            let role = string(element, kAXRoleAttribute)
            if role == kAXWindowRole || role == kAXApplicationRole {
                break
            }
            if !isSecureTextField(element),
               let selection = string(element, kAXSelectedTextAttribute)
                   .flatMap({ normalizedHumanText($0, limit: selectedTextLimit, collapsesWhitespace: false) }) {
                return selection
            }
            guard hops < maximumParentHops else { break }
            hops += 1
            current = self.element(element, kAXParentAttribute)
        }
        return nil
    }
}

/// Reads the element under `point` and the selection it sits in, in the app
/// that owns the captured window. Skips silently without Accessibility permission. An
/// element owned by another process (a floating panel above the window) is
/// ignored so the marker never points at something outside the capture.
func readPointerAccessibility(
    at point: CGPoint,
    ownerProcessIdentifier: pid_t
) -> (element: PointerElement?, selectedText: String?) {
    guard AXIsProcessTrusted() else { return (nil, nil) }
    let systemWide = AXUIElementCreateSystemWide()
    // A timeout on the system-wide element applies to every element.
    AXUIElementSetMessagingTimeout(systemWide, accessibilityMessagingTimeoutSeconds)

    let reader = AccessibilityReader()
    var hit: AXUIElement?
    let hitError = AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &hit)
    if hitError == .cannotComplete {
        return (nil, nil)
    }

    var hitProcessIdentifier: pid_t = 0
    guard hitError == .success,
          let hit,
          AXUIElementGetPid(hit, &hitProcessIdentifier) == .success,
          hitProcessIdentifier == ownerProcessIdentifier
    else {
        return (nil, nil)
    }
    let element = reader.describe(hit)
    let selectedText = reader.timedOut ? nil : reader.selectedText(around: hit)
    return (element, selectedText)
}

/// One element the picker can outline: the hit element or one of its ancestors.
struct HoverTarget {
    let frame: CGRect
    let label: String?
}

/// How far up the tree ⌥↑ can grow a pick (cell, row, table, pane).
private let maximumHoverLevels = 6

/// The element under `point` and its distinct ancestors, smallest first, each clipped
/// to the window. Ancestors that share a frame with a smaller one are skipped, and the
/// walk stops at the window or at an element that would outline most of it.
func pointerHoverTargets(at point: CGPoint, owner: pid_t, window: CGRect) -> [HoverTarget] {
    let app = AXUIElementCreateApplication(owner)
    AXUIElementSetMessagingTimeout(app, accessibilityMessagingTimeoutSeconds)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &hit) == .success,
          let hit else { return [] }
    let reader = AccessibilityReader()
    let windowArea = window.width * window.height
    var targets: [HoverTarget] = []
    var current: AXUIElement? = hit
    var hops = 0
    while let element = current, !reader.timedOut, targets.count < maximumHoverLevels, hops < 12 {
        let role = reader.string(element, kAXRoleAttribute)
        if role == kAXWindowRole || role == kAXApplicationRole { break }
        if let frame = reader.frame(element) {
            let clipped = frame.intersection(window)
            guard clipped.contains(point), clipped.width * clipped.height < windowArea * maximumOutlinedWindowShare
            else { break }
            if targets.last?.frame != clipped {
                let label = reader.string(element, kAXRoleDescriptionAttribute)
                    .flatMap { normalizedHumanText($0, limit: 40) }
                targets.append(HoverTarget(frame: clipped, label: label))
            }
        }
        hops += 1
        current = reader.element(element, kAXParentAttribute)
    }
    return targets
}

/// A light halo keeps the same line readable over dark and light pixels.
func strokeSelection(_ path: CGPath, in context: CGContext, scale: CGFloat) {
    context.setLineCap(.round)
    context.setLineJoin(.round)
    for (width, color) in [(5.0, markerWhite), (3.0, markerBlue)] {
        context.addPath(path)
        context.setLineWidth(CGFloat(width) * scale)
        context.setStrokeColor(color)
        context.strokePath()
    }
}

/// Draws the element outline and pointer dot into a copy of `image`, which
/// shows the window at `context.windowBounds`. Returns nil if drawing fails.
func drawPointMarker(on image: CGImage, context point: PointContext) -> CGImage? {
    let bounds = point.windowBounds
    guard bounds.width > 0, bounds.height > 0 else { return nil }
    let scaleX = CGFloat(image.width) / bounds.width
    let scaleY = CGFloat(image.height) / bounds.height
    if case let .crop(rect) = point.selection?.mark {
        let pixels = rect.offsetBy(dx: -bounds.minX, dy: -bounds.minY)
            .applying(CGAffineTransform(scaleX: scaleX, y: scaleY))
        return image.cropping(to: pixels.integral)
    }
    guard let context = sRGBBitmapContext(width: image.width, height: image.height) else { return nil }
    let scale = min(scaleX, scaleY)
    let imageHeight = CGFloat(image.height)
    // Window-relative rects use a top-left origin; CGContext uses bottom-left.
    func imageRect(_ rect: CGRect) -> CGRect {
        CGRect(
            x: rect.minX * scaleX,
            y: imageHeight - rect.maxY * scaleY,
            width: rect.width * scaleX,
            height: rect.height * scaleY
        )
    }

    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))

    if case let .lasso(points) = point.selection?.mark {
        let path = CGMutablePath()
        path.addLines(between: points.map {
            CGPoint(x: ($0.x - bounds.minX) * scaleX, y: imageHeight - ($0.y - bounds.minY) * scaleY)
        })
        strokeSelection(path, in: context, scale: scale)
        return context.makeImage()
    }
    if let frame = point.outlinedElementFrame {
        let rect = imageRect(frame)
        let radius = min(6 * scale, rect.width / 2, rect.height / 2)
        let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)
        // A deliberate selection outlines the control without obscuring its label.
        if point.selection != nil {
            strokeSelection(path, in: context, scale: scale)
            return context.makeImage()
        }
        context.addPath(path)
        context.setFillColor(markerBlue.copy(alpha: 0.12) ?? markerBlue)
        context.fillPath()
        context.addPath(path)
        context.setStrokeColor(markerBlue.copy(alpha: 0.95) ?? markerBlue)
        context.setLineWidth(2 * scale)
        context.strokePath()
    }

    let pointer = imageRect(CGRect(origin: point.windowRelativePointer, size: .zero)).origin
    func fillCircle(radius: CGFloat, color: CGColor) {
        context.setFillColor(color)
        context.fillEllipse(in: CGRect(
            x: pointer.x - radius,
            y: pointer.y - radius,
            width: radius * 2,
            height: radius * 2
        ))
    }
    fillCircle(radius: 14 * scale, color: markerBlue.copy(alpha: 0.25) ?? markerBlue)
    fillCircle(radius: 8 * scale, color: markerWhite)
    fillCircle(radius: 6 * scale, color: markerBlue)

    return context.makeImage()
}
