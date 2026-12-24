import AppKit
import CoreGraphics
import Foundation
import QuartzCore

/// Who is being asked: their color for the outline, their name at the pointer.
struct PointLook {
    private struct Message: Decodable {
        let color: String
        let name: String
        let privateLabel: String
    }

    static let neutral = NSColor(srgbRed: 0.55, green: 0.55, blue: 0.59, alpha: 1)
    var tint = neutral
    var name = ""
    var privateLabel = ""

    init() {}

    /// `look {"color":"#rrggbb","name":"…","privateLabel":"…"}`
    init?(command: String) {
        guard command.hasPrefix("look "),
            let message = try? JSONDecoder().decode(Message.self, from: Data(command.dropFirst(5).utf8)),
            message.color.count == 7, message.color.hasPrefix("#"),
            let rgb = UInt32(message.color.dropFirst(), radix: 16)
        else { return nil }
        let channel = { (shift: UInt32) in CGFloat((rgb >> shift) & 0xff) / 255 }
        tint = NSColor(srgbRed: channel(16), green: channel(8), blue: channel(0), alpha: 1)
        name = message.name
        privateLabel = message.privateLabel
    }

    /// Black or white, whichever reads better on the tint.
    static func ink(on tint: NSColor) -> NSColor {
        let linear = { (value: CGFloat) in value <= 0.04045 ? value / 12.92 : pow((value + 0.055) / 1.055, 2.4) }
        let light = 0.2126 * linear(tint.redComponent) + 0.7152 * linear(tint.greenComponent)
            + 0.0722 * linear(tint.blueComponent)
        return light > 0.179 ? NSColor(white: 0.07, alpha: 1) : .white
    }
}

private let outlineMoveDuration = 0.09
private let dragThreshold: CGFloat = 6
private let tagHeight: CGFloat = 21

final class PointOverlay {
    private let emitter: NDJSONEmitter
    private let outputDirectory: URL
    private let lookups = DispatchQueue(label: "dev.synara.point.lookup", qos: .userInteractive)
    private let captures = DispatchQueue(label: "dev.synara.point.capture", qos: .userInitiated)
    private var panels: [NSPanel] = []
    private var views: [PointOverlayView] { panels.compactMap { $0.contentView as? PointOverlayView } }
    private var activeCapture: OneFrameWindowCapture?

    init(emitter: NDJSONEmitter, outputDirectory: URL) {
        self.emitter = emitter
        self.outputDirectory = outputDirectory
    }

    func start() {
        dispatchPrecondition(condition: .onQueue(.main))
        let ownProcess = getppid()
        lookups.async { PointLookup.wakeWebApps(excluding: ownProcess) }
        panels = NSScreen.screens.map(panel)
        panels.forEach { $0.orderFrontRegardless() }
    }

    /// The keyboard stays in the quick chat, so its keys arrive as commands.
    func handle(command: String) {
        switch command {
        case "take": views.forEach { $0.take() }
        case "grow": views.forEach { $0.step(by: 1) }
        case "shrink": views.forEach { $0.step(by: -1) }
        default: if let look = PointLook(command: command) { views.forEach { $0.look = look } }
        }
    }

    private func panel(for screen: NSScreen) -> NSPanel {
        let panel = NSPanel(
            contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: false)
        // Above every app's windows (0), below the quick chat (floating, 3).
        panel.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue - 1)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        // Set on purpose: a clear window otherwise lets clicks through to the app below.
        panel.ignoresMouseEvents = false
        panel.setFrame(screen.frame, display: false)
        let view = PointOverlayView(frame: CGRect(origin: .zero, size: screen.frame.size), lookups: lookups)
        view.onPick = { [weak self] pick in self?.hand(over: pick) }
        panel.contentView = view
        return panel
    }

    private func hand(over pick: PointPick) {
        let id = UUID().uuidString.lowercased()
        lookups.async { [self] in
            let content = PointLookup.content(of: pick.hit, level: pick.area == nil ? pick.level : nil)
            captures.async { self.capture(pick, content: content, id: id) }
        }
    }

    private func capture(_ pick: PointPick, content: PointedContent, id: String) {
        guard CGPreflightScreenCaptureAccess() else {
            emit(pick, content: content, id: id, file: nil, failure: "screen-recording-required")
            return
        }
        // Nothing is excluded: people point at Synara's own chats too.
        guard case let .success(window) = DispatchQueue.main.sync(execute: {
            selectWindow(withID: pick.hit.window.windowID, excludedBundleIdentifier: "")
        }) else {
            emit(pick, content: content, id: id, file: nil, failure: "window_unavailable")
            return
        }
        let done = DispatchSemaphore(value: 0)
        var image: CGImage?
        activeCapture = OneFrameWindowCapture(selectedWindow: window) { result in
            image = try? result.get()
            done.signal()
        }
        activeCapture?.start()
        done.wait()
        activeCapture = nil
        let marked = image.flatMap { markPoint(on: $0, pick: pick) }
        let file = marked.flatMap { try? writePrivatePNG(encodePNGUnderAttachmentLimit($0), id: id, to: outputDirectory) }
        emit(pick, content: content, id: id, file: file, failure: file == nil ? "capture_failed" : nil)
    }

    private func emit(
        _ pick: PointPick, content: PointedContent, id: String,
        file: (path: String, name: String)?, failure: String?
    ) {
        let window = pick.hit.window
        let fields: [String: Any?] = [
            "type": "pointed",
            "id": id,
            "capturedAt": appSnapTimestamp(),
            "adds": pick.adds,
            "path": file?.path,
            "name": file?.name,
            "imageFailure": failure,
            "sourceAppName": window.appName,
            "sourceBundleIdentifier": window.bundleIdentifier,
            "sourceAppIconDataUrl": window.appIconDataURL,
            "sourceWindowTitle": window.title,
            "text": content.text,
            "pageUrl": content.pageAddress,
            "linkUrl": content.linkAddress,
        ]
        emitter.emit(fields.compactMapValues { $0 })
    }
}

struct PointPick {
    let hit: PointHit
    let level: Int
    let area: CGRect?
    let adds: Bool
    let tint: NSColor

    var frame: CGRect { area ?? hit.frame(at: level) }
}

private func markPoint(on image: CGImage, pick: PointPick) -> CGImage? {
    let window = pick.hit.window.bounds
    let scale = CGFloat(image.width) / window.width
    let rect = pick.frame.offsetBy(dx: -window.minX, dy: -window.minY)
        .applying(CGAffineTransform(scaleX: scale, y: scale))
    if pick.area != nil { return image.cropping(to: rect.integral) }
    guard !pick.hit.levels.isEmpty else { return image }
    guard let context = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
    else { return nil }
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    // The window's points count down from the top, the image's up from the bottom.
    let outline = CGRect(x: rect.minX, y: CGFloat(image.height) - rect.maxY, width: rect.width, height: rect.height)
        .insetBy(dx: -2 * scale, dy: -2 * scale)
    let path = CGPath(roundedRect: outline, cornerWidth: 6 * scale, cornerHeight: 6 * scale, transform: nil)
    for (width, color) in [(5, NSColor.white), (3, pick.tint)] {
        context.addPath(path)
        context.setLineWidth(CGFloat(width) * scale)
        context.setStrokeColor(color.cgColor)
        context.strokePath()
    }
    return context.makeImage()
}

final class PointOverlayView: NSView {
    var onPick: ((PointPick) -> Void)?
    var look = PointLook() { didSet { paint() } }

    private let lookups: DispatchQueue
    private let outline = NSView()
    private let nameTag = NSView()
    private let words = NSTextField(labelWithString: "")
    private var hit: PointHit?
    private var level = 0
    private var looking = false
    private var scrollTravel: CGFloat = 0
    private var pressed: CGPoint?
    private var area: CGRect?

    init(frame: CGRect, lookups: DispatchQueue) {
        self.lookups = lookups
        super.init(frame: frame)
        wantsLayer = true
        outline.wantsLayer = true
        outline.layer?.borderWidth = 1.5
        outline.layer?.cornerRadius = 7
        nameTag.wantsLayer = true
        nameTag.layer?.cornerRadius = tagHeight / 2
        words.font = .systemFont(ofSize: 11.5, weight: .semibold)
        words.maximumNumberOfLines = 1
        nameTag.addSubview(words)
        for view in [outline, nameTag] {
            view.isHidden = true
            addSubview(view)
        }
        paint()
        addTrackingArea(NSTrackingArea(
            rect: .zero, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited, .inVisibleRect], owner: self))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Built in code only.") }

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    /// The outline and the tag are pictures; the pointer always talks to this view.
    override func hitTest(_ point: NSPoint) -> NSView? { bounds.contains(convert(point, from: superview)) ? self : nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window?.frame.contains(NSEvent.mouseLocation) == true { follow() }
    }

    override func mouseMoved(with event: NSEvent) { follow() }
    override func mouseEntered(with event: NSEvent) { follow() }
    override func mouseExited(with event: NSEvent) { if pressed == nil { show(nil) } }

    private func follow() {
        placeTag()
        lookUp()
    }

    override func scrollWheel(with event: NSEvent) {
        scrollTravel += event.scrollingDeltaY
        guard abs(scrollTravel) >= (event.hasPreciseScrollingDeltas ? 24 : 1) else { return }
        step(by: scrollTravel > 0 ? 1 : -1)
        scrollTravel = 0
    }

    func step(by delta: Int) {
        guard let hit, hit.levels.count > 1, pressed == nil else { return }
        level = min(max(level + delta, 0), hit.levels.count - 1)
        paint()
        place(over: hit.frame(at: level))
    }

    func take() {
        guard let hit, !hit.window.isPrivate, pressed == nil else { return }
        pulse()
        onPick?(PointPick(hit: hit, level: level, area: nil, adds: false, tint: look.tint))
    }

    override func mouseDown(with event: NSEvent) { pressed = pointer() }

    override func mouseDragged(with event: NSEvent) {
        guard let pressed, let window = hit?.window, !window.isPrivate else { return }
        placeTag()
        let now = pointer()
        guard area != nil || hypot(now.x - pressed.x, now.y - pressed.y) >= dragThreshold else { return }
        let drawn = CGRect(x: pressed.x, y: pressed.y, width: now.x - pressed.x, height: now.y - pressed.y).standardized
        area = drawn.intersection(window.bounds)
        if let area, !area.isNull { place(over: area, moves: false) }
    }

    override func mouseUp(with event: NSEvent) {
        let point = pressed ?? pointer()
        let drawn = area
        pressed = nil
        area = nil
        let adds = event.modifierFlags.contains(.command)
        if hit?.window.isPrivate == true { return }
        if let hit, drawn != nil || hit.frame(at: level).contains(point) {
            if let drawn, drawn.isNull || drawn.width < dragThreshold || drawn.height < dragThreshold { return lookUp() }
            pulse()
            onPick?(PointPick(hit: hit, level: level, area: drawn, adds: adds, tint: look.tint))
            return
        }
        // A click quicker than the first look: find out what it was on, then hand that over.
        lookups.async { [weak self] in
            guard let hit = PointLookup.hit(at: point) else { return }
            DispatchQueue.main.async {
                self?.show(hit)
                guard let self, let hit = self.hit, !hit.window.isPrivate else { return }
                self.onPick?(PointPick(hit: hit, level: self.level, area: nil, adds: adds, tint: self.look.tint))
            }
        }
    }

    /// One look at a time, so an unresponsive app never leaves a queue of stale outlines behind.
    private func lookUp() {
        let point = pointer()
        guard !looking, pressed == nil else { return }
        if let hit, !hit.levels.isEmpty, hit.frame(at: 0).contains(point), hit.point == point { return }
        looking = true
        lookups.async { [weak self] in
            let hit = PointLookup.hit(at: point)
            DispatchQueue.main.async {
                guard let self else { return }
                self.looking = false
                guard self.pressed == nil else { return }
                // The pointer may have moved on to another display meanwhile.
                guard self.window?.frame.contains(NSEvent.mouseLocation) == true else { return self.show(nil) }
                self.show(hit)
                if self.pointer() != point { self.lookUp() }
            }
        }
    }

    func show(_ next: PointHit?) {
        // Moving inside the same thing keeps the size the user scrolled to.
        let same = next.map { next in hit.map { $0.window.windowID == next.window.windowID && $0.chain == next.chain } ?? false }
        hit = next
        guard let next else {
            outline.isHidden = true
            nameTag.isHidden = true
            return
        }
        if same != true { level = PointTarget.firstLevel(next.levels, of: next.chain) }
        paint()
        place(over: next.frame(at: level))
        outline.isHidden = next.window.isPrivate
    }

    private func paint() {
        let hidden = hit?.window.isPrivate == true
        let tint = hidden ? PointLook.neutral : look.tint
        outline.layer?.borderColor = tint.cgColor
        outline.layer?.backgroundColor = tint.withAlphaComponent(0.14).cgColor
        nameTag.layer?.backgroundColor = tint.cgColor
        words.textColor = PointLook.ink(on: tint)
        words.stringValue = hidden ? look.privateLabel : [look.name, grownBy()].compactMap { $0 }.joined(separator: "  ")
        placeTag()
    }

    private func grownBy() -> String? {
        guard let hit, hit.levels.count > 1, level > PointTarget.firstLevel(hit.levels, of: hit.chain) else { return nil }
        return "\(level + 1)/\(hit.levels.count)"
    }

    /// Beside the arrow, and on its other side where the screen ends.
    private func placeTag() {
        let size = words.intrinsicContentSize
        let width = ceil(size.width) + 16
        let point = toView(CGRect(origin: pointer(), size: .zero)).origin
        let x = point.x + 14 + width > bounds.maxX ? point.x - width - 4 : point.x + 14
        let y = point.y + 16 + tagHeight > bounds.maxY ? point.y - tagHeight - 4 : point.y + 16
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        nameTag.isHidden = words.stringValue.isEmpty || !bounds.contains(point)
        nameTag.frame = CGRect(x: x, y: y, width: width, height: tagHeight)
        // A label draws a little inside its frame.
        words.frame = CGRect(x: 6, y: (tagHeight - size.height) / 2, width: ceil(size.width) + 4, height: size.height)
        CATransaction.commit()
    }

    private func place(over frame: CGRect, moves: Bool = true) {
        let local = toView(frame).insetBy(dx: -3, dy: -3).intersection(bounds)
        guard !local.isNull else { return }
        let appears = outline.isHidden
        outline.isHidden = false
        NSAnimationContext.runAnimationGroup { context in
            context.duration = appears || !moves || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
                ? 0 : outlineMoveDuration
            context.timingFunction = CAMediaTimingFunction(name: .easeOut)
            context.allowsImplicitAnimation = true
            outline.animator().frame = local
        }
    }

    private func pulse() {
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let fill = CABasicAnimation(keyPath: "backgroundColor")
        fill.fromValue = look.tint.withAlphaComponent(0.4).cgColor
        fill.duration = 0.25
        outline.layer?.add(fill, forKey: "pick")
    }

    /// The pointer in global CoreGraphics points, which the window list and accessibility use.
    private func pointer() -> CGPoint {
        let point = NSEvent.mouseLocation
        return CGPoint(x: point.x, y: NSScreen.screens[0].frame.height - point.y)
    }

    private func toView(_ rect: CGRect) -> CGRect {
        guard let frame = window?.frame else { return rect }
        return rect.offsetBy(dx: -frame.minX, dy: frame.maxY - NSScreen.screens[0].frame.height)
    }
}
