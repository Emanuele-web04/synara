import AppKit

/// Use the running bundle itself as the file pasteboard writer.
private final class AppDragView: NSButton, NSDraggingSource {
    let url: NSURL
    init(appName: String, path: String) {
        url = NSURL(fileURLWithPath: path)
        super.init(frame: .zero)
        title = appName
        image = NSWorkspace.shared.icon(forFile: path)
        image?.size = NSSize(width: 20, height: 20)
        imagePosition = .imageLeading
        bezelStyle = .regularSquare
        isBordered = true
        setAccessibilityLabel("Drag \(appName) into the permission list")
    }
    required init?(coder: NSCoder) { fatalError() }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func mouseDown(with event: NSEvent) {
        let item = NSDraggingItem(pasteboardWriter: url)
        guard let snapshot = bitmapImageRepForCachingDisplay(in: bounds) else { return }
        cacheDisplay(in: bounds, to: snapshot)
        let preview = NSImage(size: bounds.size)
        preview.addRepresentation(snapshot)
        item.setDraggingFrame(bounds, contents: preview)
        beginDraggingSession(with: [item], event: event, source: self)
    }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
}

private final class GuideCard: NSVisualEffectView {
    override var isFlipped: Bool { true }
}

@MainActor
final class GrantCoach: NSObject {
    private let appName: String
    private let appPath: String
    private let pane: String
    private var isPresented = false
    private var settingsOpen = false
    private var panel: NSPanel?
    private var followTimer: Timer?
    private var escapeMonitor: Any?
    private var onDismissed: (() -> Void)?
    private var lastFollow = CGRect.null
    init(appName: String, appPath: String, pane: String) {
        self.appName = appName
        self.pane = pane
        self.appPath = appPath
        super.init()
    }
    func present(onDismissed: @escaping () -> Void) {
        self.onDismissed = onDismissed
        if panel == nil { build() }
        isPresented = true
        settingsOpen = false
        lastFollow = .null
        installEscapeMonitor()
        follow()
        followTimer?.invalidate()
        followTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.follow() }
        }
    }
    func dismiss() {
        guard isPresented else { return }
        isPresented = false
        settingsOpen = false
        followTimer?.invalidate()
        followTimer = nil
        removeEscapeMonitor()
        panel?.orderOut(nil)
    }
    func dismissFromEscape() {
        guard isPresented else { return }
        dismiss()
        onDismissed?()
    }
    @objc private func closeGuide() {
        dismissFromEscape()
    }
    private func installEscapeMonitor() {
        guard escapeMonitor == nil else { return }
        escapeMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let strongSelf = self else { return event }
            if event.keyCode == 53 {
                Task { @MainActor in strongSelf.dismissFromEscape() }
                return nil
            }
            return event
        }
    }
    private func removeEscapeMonitor() {
        if let monitor = escapeMonitor {
            NSEvent.removeMonitor(monitor)
            escapeMonitor = nil
        }
    }
    private func build() {
        let version = ProcessInfo.processInfo.operatingSystemVersion
        let modern = (version.majorVersion, version.minorVersion) >= (27, 3)
        let width: CGFloat = 360, pad: CGFloat = 16
        let contentWidth = width - 2 * pad
        let card = GuideCard()
        card.material = .popover
        card.state = .active
        card.wantsLayer = true
        card.layer?.cornerRadius = 16
        card.layer?.cornerCurve = .continuous
        card.layer?.masksToBounds = true
        var y = pad
        func row(_ symbol: String, _ text: String, heading: Bool = false) {
            let label = NSTextField(wrappingLabelWithString: text)
            label.font = .systemFont(ofSize: 13, weight: heading ? .semibold : .regular)
            let w = contentWidth - 28 - (heading ? 24 : 0)
            label.preferredMaxLayoutWidth = w
            let h = max(20, ceil(label.intrinsicContentSize.height))
            label.frame = NSRect(x: pad + 26, y: y, width: w, height: h)
            card.addSubview(label)
            let icon = NSImageView(frame: NSRect(x: pad, y: y + 1, width: 18, height: 18))
            icon.image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)
            icon.contentTintColor = heading ? .labelColor : .controlAccentColor
            icon.imageScaling = .scaleProportionallyUpOrDown
            card.addSubview(icon)
            y += h + 10
        }
        if modern {
            switch pane {
            case "accessibility":
                row("gearshape", "Allow app control", heading: true)
                row("lock.shield", "In Privacy & Security, open System & App Protection Override.")
            case "input-monitoring":
                row("gearshape", "Input Monitoring", heading: true)
            default:
                row("gearshape", "Screen & System Audio Recording", heading: true)
            }
            row("plus.circle", "Turn on \(appName). If it’s missing, click + and select \(appName) in Applications.")
            if pane == "accessibility" {
                row("app.badge.checkmark", "If prompted, click Choose Apps. Select only the apps \(appName) should control.")
            }
            row("checkmark.shield", "Authenticate if prompted. Restart \(appName) if macOS asks.")
        } else {
            row("arrow.up", "Drag \(appName) into the list, then turn it on.", heading: true)
            let chip = AppDragView(appName: appName, path: appPath)
            chip.frame = NSRect(x: pad, y: y, width: contentWidth, height: 36)
            card.addSubview(chip)
            y += 46
        }
        let height = y - 10 + pad
        let panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: width, height: height),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.level = .statusBar
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isMovableByWindowBackground = true
        panel.contentView = card
        let close = NSButton(title: "", target: self, action: #selector(closeGuide))
        close.image = NSImage(systemSymbolName: "xmark", accessibilityDescription: nil)
        close.setAccessibilityLabel("Close permission guide")
        close.frame = NSRect(x: width - pad - 20, y: pad, width: 20, height: 20)
        close.isBordered = false
        close.contentTintColor = .secondaryLabelColor
        card.addSubview(close)
        panel.setAccessibilityLabel("\(appName) permission guide")
        self.panel = panel
    }
    private func follow() {
        guard isPresented, let panel else { return }
        guard let settings = settingsCocoaFrame() else {
            // System Settings is closed: hide the coach instead of parking it
            // mid-screen. The session survives; reopening Settings (or pressing
            // Grant again) brings the coach back.
            if settingsOpen {
                settingsOpen = false
                panel.orderOut(nil)
            }
            return
        }
        let size = panel.frame.size
        let next = attachedFrame(settings: settings, size: size)
        if !settingsOpen {
            settingsOpen = true
            panel.orderFrontRegardless()
        }
        if !lastFollow.isNull {
            if abs(next.midX - lastFollow.midX) < 3, abs(next.midY - lastFollow.midY) < 3 { return }
        }
        lastFollow = next
        panel.setFrame(next, display: true)
    }
    private func attachedFrame(settings: CGRect, size: CGSize) -> CGRect {
        let screen = NSScreen.screens.first { $0.frame.contains(CGPoint(x: settings.midX, y: settings.midY)) } ?? NSScreen.main
        let visible = screen?.visibleFrame ?? settings
        let gap: CGFloat = 10
        var x = settings.midX + settings.width * 0.16 - size.width / 2
        var y = settings.minY - size.height - gap
        // Keep the Add button and the app list clear, even on a short display.
        if y < visible.minY {
            y = settings.maxY - size.height
            x = settings.maxX + size.width + gap <= visible.maxX
                ? settings.maxX + gap : settings.minX - size.width - gap
        }
        return CGRect(x: max(visible.minX, min(x, visible.maxX - size.width)),
                      y: max(visible.minY, min(y, visible.maxY - size.height)),
                      width: size.width, height: size.height)
    }
    private func settingsCocoaFrame() -> CGRect? {
        let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        guard let info = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return nil }
        guard let pid = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first?.processIdentifier else { return nil }
        var best: CGRect?
        var bestArea: CGFloat = 0
        for w in info {
            guard w[kCGWindowOwnerPID as String] as? pid_t == pid else { continue }
            guard (w[kCGWindowLayer as String] as? Int ?? 0) == 0 else { continue }
            let raw = w[kCGWindowBounds as String] as? [String: CGFloat] ?? [:]
            let cg = CGRect(x: raw["X"] ?? 0, y: raw["Y"] ?? 0, width: raw["Width"] ?? 0, height: raw["Height"] ?? 0)
            guard cg.width >= 480, cg.height >= 360 else { continue }
            let area = cg.width * cg.height
            if area > bestArea {
                bestArea = area
                let maxY = (NSScreen.screens.first { $0.frame.origin == .zero } ?? NSScreen.main)?.frame.maxY ?? cg.maxY
                best = CGRect(x: cg.origin.x, y: maxY - cg.origin.y - cg.height, width: cg.width, height: cg.height)
            }
        }
        return best
    }
}
