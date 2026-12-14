import CoreGraphics
import Foundation

/// Reads request lines from the parent process on stdin. `trigger` fires the
/// capture gesture (used when Electron owns shortcut detection via its global
/// accelerator registration, so the helper needs no keyboard event tap).
/// `point <requestId>` captures the window under the pointer and reports what
/// the pointer is on. `select <requestId>` starts an interactive screen pick.
/// `list-windows` and `capture-window` serve the composer
/// window picker. All requests work in every watch mode.
final class ExternalTriggerListener {
    private let emitter: NDJSONEmitter
    private let emitsReady: Bool
    private let onTrigger: () -> Void
    private let onSelect: @MainActor (String) -> Void
    private let onPoint: (String, CGPoint?) -> Void
    private let onListWindows: (String) -> Void
    private let onCaptureWindow: (String, CGWindowID) -> Void
    private var buffer = Data()

    init(
        emitter: NDJSONEmitter,
        emitsReady: Bool,
        onTrigger: @escaping () -> Void,
        onSelect: @escaping @MainActor (String) -> Void,
        onPoint: @escaping (String, CGPoint?) -> Void,
        onListWindows: @escaping (String) -> Void,
        onCaptureWindow: @escaping (String, CGWindowID) -> Void
    ) {
        self.emitter = emitter
        self.emitsReady = emitsReady
        self.onTrigger = onTrigger
        self.onSelect = onSelect
        self.onPoint = onPoint
        self.onListWindows = onListWindows
        self.onCaptureWindow = onCaptureWindow
    }

    func start() {
        FileHandle.standardInput.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let self else { return }
            if data.isEmpty {
                // EOF: the parent closed stdin; ParentProcessMonitor owns exit.
                FileHandle.standardInput.readabilityHandler = nil
                return
            }
            self.consume(data)
        }
        if emitsReady {
            emitter.emitReady()
        }
    }

    private func consume(_ data: Data) {
        buffer.append(data)
        while let newlineIndex = buffer.firstIndex(of: UInt8(ascii: "\n")) {
            let line = String(data: buffer[buffer.startIndex ..< newlineIndex], encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            buffer.removeSubrange(buffer.startIndex ... newlineIndex)
            guard let line, !line.isEmpty else {
                continue
            }
            handle(line: line)
        }
    }

    private func emitInvalidRequest(
        message: String,
        id: String? = nil,
        requestId: String? = nil
    ) {
        emitter.emitError(
            AppSnapFailure(
                code: "invalid_request",
                message: message
            ),
            capturedAt: appSnapTimestamp(),
            id: id,
            requestId: requestId
        )
    }

    private func handle(line: String) {
        let parts = line.split(
            separator: " ",
            maxSplits: 2,
            omittingEmptySubsequences: true
        ).map(String.init)

        switch parts.first {
        case "trigger" where parts.count == 1:
            DispatchQueue.main.async { [onTrigger] in
                onTrigger()
            }
        case "select" where parts.count == 2:
            let requestId = parts[1]
            DispatchQueue.main.async { [onSelect] in onSelect(requestId) }
        case "point" where parts.count == 2 || parts.count == 3:
            // `point <id> [x,y]`: Electron's pointer at the press, in global points. The helper
            // starts after the press, so reading the pointer itself would be late.
            var location: CGPoint?
            if parts.count == 3 {
                let coordinates = parts[2].split(separator: ",").compactMap { Double($0) }
                guard coordinates.count == 2, coordinates.allSatisfy(\.isFinite) else {
                    emitInvalidRequest(message: "point needs a pointer as x,y.", id: parts[1])
                    return
                }
                location = CGPoint(x: coordinates[0], y: coordinates[1])
            }
            let requestId = parts[1]
            DispatchQueue.main.async { [onPoint] in
                onPoint(requestId, location)
            }
        case "list-windows" where parts.count == 2:
            let requestId = parts[1]
            DispatchQueue.main.async { [onListWindows] in
                onListWindows(requestId)
            }
        case "capture-window" where parts.count == 3:
            guard let windowID = UInt32(parts[2]) else {
                emitInvalidRequest(
                    message: "capture-window requires a numeric window id.",
                    id: parts[1]
                )
                return
            }
            let requestId = parts[1]
            DispatchQueue.main.async { [onCaptureWindow] in
                onCaptureWindow(requestId, CGWindowID(windowID))
            }
        default:
            // Well-formed `point <id>` and `list-windows <id>` lines always
            // match a case above, so unknown lines carry no requestId to
            // correlate with.
            emitInvalidRequest(message: "Unknown AppSnap helper request.")
        }
    }
}
