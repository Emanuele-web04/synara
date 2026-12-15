import AppKit
import CoreGraphics

/// Positions stay in global screen points until a single source window has been resolved.
struct ScreenSelection {
    enum Mark {
        case lasso([CGPoint])
        case crop(CGRect)

        var bounds: CGRect {
            switch self {
            case .crop(let rect): return rect
            case .lasso(let points):
                let path = CGMutablePath()
                path.addLines(between: points)
                return path.boundingBoxOfPath
            }
        }
    }
    let location: CGPoint
    let mark: Mark?
}

private final class SelectionPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}

/// A nonactivating panel consumes the picking gesture. The app underneath never
/// receives a click, and we remove the overlay before capturing its window.
final class PointSelectionView: NSView {
    private var finish: ((ScreenSelection?) -> Void)?
    private var points: [CGPoint] = []
    private var cropping = false
    private var retryCrop = false
    /// The element under the pointer and its ancestors, smallest first. ⌥↑/↓ or the
    /// scroll wheel picks which one is outlined, so a cell can grow to its row or table.
    private var hoverTargets: [HoverTarget] = []
    private var hoverLevel = 0
    private var scrollTravel: CGFloat = 0
    private var hoverTarget: HoverTarget? {
        hoverTargets.indices.contains(hoverLevel) ? hoverTargets[hoverLevel] : nil
    }
    private var hover: CGRect? { hoverTarget?.frame }
    private var screenOrigin = CGPoint.zero
    private var inspecting = false
    private let hitTests = DispatchQueue(label: "dev.synara.appsnap.selection")

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    static func present(_ finish: @escaping (ScreenSelection?) -> Void) -> NSPanel? {
        guard let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) else {
            finish(nil)
            return nil
        }
        let frame = screen.visibleFrame
        let panel = SelectionPanel(
            contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
            defer: false)
        panel.level = .popUpMenu
        panel.collectionBehavior = [.fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.acceptsMouseMovedEvents = true
        panel.isReleasedWhenClosed = false
        let view = PointSelectionView(frame: CGRect(origin: .zero, size: frame.size))
        view.screenOrigin = cgGlobalPoint(
            fromAppKit: CGPoint(x: frame.minX, y: frame.maxY),
            primaryScreenHeight: NSScreen.screens[0].frame.height)
        view.finish = finish
        panel.contentView = view
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(view)
        view.inspect()
        return panel
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .crosshair)
    }

    override func cancelOperation(_ sender: Any?) { complete(nil) }
    override func rightMouseDown(with event: NSEvent) { complete(nil) }
    override func keyDown(with event: NSEvent) {
        switch event.keyCode {
        case 53: complete(nil)
        case 126: stepHover(by: 1)  // ↑ (with or without ⌥): grow to the parent
        case 125: stepHover(by: -1)  // ↓: shrink back toward the element under the pointer
        default: super.keyDown(with: event)
        }
    }

    override func scrollWheel(with event: NSEvent) {
        guard points.isEmpty else { return }
        scrollTravel += event.scrollingDeltaY
        let step: CGFloat = event.hasPreciseScrollingDeltas ? 24 : 1
        if abs(scrollTravel) >= step {
            stepHover(by: scrollTravel > 0 ? 1 : -1)
            scrollTravel = 0
        }
    }

    private func stepHover(by delta: Int) {
        guard points.isEmpty, !hoverTargets.isEmpty else { return }
        let level = min(max(hoverLevel + delta, 0), hoverTargets.count - 1)
        guard level != hoverLevel else { return }
        hoverLevel = level
        needsDisplay = true
    }

    private func complete(_ selection: ScreenSelection?) {
        let callback = finish
        finish = nil
        callback?(selection)
    }

    override func mouseMoved(with event: NSEvent) { inspect() }

    /// At most one AX query in flight. Coalesce moves rather than queuing a
    /// trail of stale highlights behind an unresponsive app.
    private func inspect() {
        guard !inspecting, points.isEmpty, finish != nil else { return }
        let position = currentPointerLocation()
        if let hover, hover.contains(position) { return }
        hoverTargets = []
        hoverLevel = 0
        needsDisplay = true
        inspecting = true
        hitTests.async { [weak self] in
            let targets = selectionHoverTargets(at: position)
            DispatchQueue.main.async {
                guard let self else { return }
                self.inspecting = false
                guard self.points.isEmpty, self.finish != nil else { return }
                let now = currentPointerLocation()
                if now != position && targets.first?.frame.contains(now) != true {
                    self.inspect()
                    return
                }
                self.hoverTargets = targets
                self.hoverLevel = 0
                self.needsDisplay = true
            }
        }
    }

    private func location(_ event: NSEvent) -> CGPoint {
        let local = convert(event.locationInWindow, from: nil)
        return CGPoint(x: local.x + screenOrigin.x, y: local.y + screenOrigin.y)
    }

    override func mouseDown(with event: NSEvent) {
        // A grown pick is the ancestor itself: send it as a crop of that element.
        if hoverLevel > 0, let hover, !event.modifierFlags.contains(.shift) {
            complete(ScreenSelection(location: CGPoint(x: hover.midX, y: hover.midY), mark: .crop(hover)))
            return
        }
        points = [location(event)]
        cropping = event.modifierFlags.contains(.shift)
        retryCrop = false
        hoverTargets = []
        hoverLevel = 0
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let last = points.last else { return }
        let point = location(event)
        if hypot(point.x - last.x, point.y - last.y) < 2 { return }
        if cropping && points.count == 2 { points[1] = point } else { points.append(point) }
        needsDisplay = true
    }

    private var mark: ScreenSelection.Mark {
        if cropping, let start = points.first, let end = points.last {
            return .crop(
                CGRect(x: start.x, y: start.y, width: end.x - start.x, height: end.y - start.y).standardized)
        }
        return .lasso(points)
    }

    override func mouseUp(with event: NSEvent) {
        guard let start = points.first else { return }
        if cropping && points.count == 2 {
            points[1] = location(event)
        } else {
            points.append(location(event))
        }
        let selection = mark
        let rect = selection.bounds
        if cropping && (rect.width < 4 || rect.height < 4) {
            // An accidental Shift-click must not silently restore a full-window attachment.
            points.removeAll()
            retryCrop = true
            inspect()
            needsDisplay = true
        } else if max(rect.width, rect.height) < 4 {
            complete(ScreenSelection(location: start, mark: nil))
        } else {
            complete(ScreenSelection(location: CGPoint(x: rect.midX, y: rect.midY), mark: selection))
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let context = NSGraphicsContext.current?.cgContext else { return }
        context.clear(dirtyRect)
        context.setFillColor(NSColor.black.withAlphaComponent(0.10).cgColor)
        context.fill(dirtyRect)
        // A fully transparent pixel lets macOS deliver the click to the target app.
        func reveal(_ rect: CGRect) {
            context.saveGState()
            context.setBlendMode(.copy)
            context.setFillColor(NSColor.black.withAlphaComponent(0.01).cgColor)
            context.fill(rect)
            context.restoreGState()
        }
        context.saveGState()
        context.translateBy(x: -screenOrigin.x, y: -screenOrigin.y)
        if points.count > 1 {
            switch mark {
            case .crop(let rect):
                reveal(rect)
                strokeSelection(CGPath(rect: rect, transform: nil), in: context, scale: 1)
            case .lasso(let pathPoints):
                let path = CGMutablePath()
                path.addLines(between: pathPoints)
                strokeSelection(path, in: context, scale: 1)
            }
        } else if let hover {
            reveal(hover)
            strokeSelection(
                CGPath(roundedRect: hover, cornerWidth: 5, cornerHeight: 5, transform: nil), in: context,
                scale: 1)
        }
        context.restoreGState()
        if points.isEmpty, let target = hoverTarget {
            drawLabelChip(for: target)
        }
        guard points.isEmpty else { return }
        let instructions =
            retryCrop
            ? "Hold ⇧ and drag a larger rectangle to crop   ·   Esc to cancel"
            : "Click an element   ·   ⌥↑ ↓ Grow or shrink   ·   Draw around an area   ·   ⇧ Drag to crop   ·   Esc to cancel"
        let hint = NSAttributedString(
            string: instructions,
            attributes: [
                .font: NSFont.systemFont(ofSize: NSFont.systemFontSize, weight: .medium),
                .foregroundColor: NSColor.labelColor,
            ])
        let size = hint.size()
        let box = CGRect(
            x: (bounds.width - size.width) / 2 - 16, y: 16, width: size.width + 32, height: size.height + 16)
        NSColor.windowBackgroundColor.setFill()
        NSBezierPath(roundedRect: box, xRadius: box.height / 2, yRadius: box.height / 2).fill()
        hint.draw(at: CGPoint(x: box.minX + 16, y: box.minY + 8))
    }

    /// A small chip on the outline naming what a click will pick ("table", "button"),
    /// with the level when the pick has grown past the element under the pointer.
    private func drawLabelChip(for target: HoverTarget) {
        let name = target.label ?? "element"
        let text = hoverTargets.count > 1 ? "\(name)  \(hoverLevel + 1)/\(hoverTargets.count)" : name
        let label = NSAttributedString(
            string: text,
            attributes: [
                .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize, weight: .semibold),
                .foregroundColor: NSColor.white,
            ])
        let size = label.size()
        let frame = target.frame.offsetBy(dx: -screenOrigin.x, dy: -screenOrigin.y)
        var chip = CGRect(x: frame.minX, y: frame.minY - size.height - 8, width: size.width + 12, height: size.height + 4)
        if chip.minY < 0 { chip.origin.y = frame.minY + 2 }
        chip.origin.x = min(max(chip.minX, 0), bounds.width - chip.width)
        NSColor(srgbRed: 0.23, green: 0.51, blue: 0.96, alpha: 1).setFill()
        NSBezierPath(roundedRect: chip, xRadius: 4, yRadius: 4).fill()
        label.draw(at: CGPoint(x: chip.minX + 6, y: chip.minY + 2))
    }
}
