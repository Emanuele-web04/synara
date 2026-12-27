import AppKit
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ScreenCaptureKit

private let maximumPNGByteCount = 10 * 1024 * 1024
private let captureTimeoutSeconds = 6.0

struct SelectedWindow {
    let windowID: CGWindowID
    let bounds: CGRect
    let sourceAppName: String?
    let sourceBundleIdentifier: String?
    let sourceAppIconDataURL: String?
    let sourceWindowTitle: String?
}

struct WindowListEntry {
    let windowID: CGWindowID
    let appName: String?
    let bundleIdentifier: String?
    let windowTitle: String?
    let appIconDataURL: String?
}

private let maximumListedWindows = 50

struct PointWindow {
    let windowID: CGWindowID
    let bounds: CGRect
    let processIdentifier: pid_t
    let appName: String?
    let bundleIdentifier: String?
    let title: String?
    let appIconDataURL: String?
    /// On the user's private list: named, but never outlined, read or captured.
    let isPrivate: Bool
}

var privatePointBundleIdentifiers = Set<String>()

private func appIconDataURL(for application: NSRunningApplication) -> String? {
    guard let bundleURL = application.bundleURL else {
        return nil
    }
    let sourceIcon = NSWorkspace.shared.icon(forFile: bundleURL.path)
    let iconSize = NSSize(width: 64, height: 64)
    let renderedIcon = NSImage(size: iconSize)
    renderedIcon.lockFocus()
    NSGraphicsContext.current?.imageInterpolation = .high
    sourceIcon.draw(
        in: NSRect(origin: .zero, size: iconSize),
        from: .zero,
        operation: .copy,
        fraction: 1
    )
    renderedIcon.unlockFocus()
    guard let tiffData = renderedIcon.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: tiffData),
          let pngData = bitmap.representation(using: .png, properties: [:]),
          pngData.count <= 128_000
    else {
        return nil
    }
    return "data:image/png;base64,\(pngData.base64EncodedString())"
}

private func number(
    in dictionary: [String: Any],
    forKey key: CFString
) -> NSNumber? {
    dictionary[key as String] as? NSNumber
}

private let windowListUnavailableFailure = AppSnapFailure(
    code: "window_list_unavailable",
    message: "macOS did not provide a window list."
)

private let excludedFrontmostApplicationFailure = AppSnapFailure(
    code: "excluded_frontmost_application",
    message: "Synara cannot capture its own window."
)

private func onScreenWindowInfo() -> [[String: Any]]? {
    CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID
    ) as? [[String: Any]]
}

/// Without Screen Recording, macOS reports every other app's window as not shareable.
private let knowsWhatIsShareable = CGPreflightScreenCaptureAccess()

private func eligibleWindow(
    _ candidate: [String: Any], mustBeShareable: Bool = true
) -> (windowID: CGWindowID, bounds: CGRect)? {
    guard number(in: candidate, forKey: kCGWindowLayer)?.intValue == 0,
          number(in: candidate, forKey: kCGWindowAlpha)?.doubleValue ?? 1 > 0,
          number(in: candidate, forKey: kCGWindowIsOnscreen)?.boolValue ?? true,
          !mustBeShareable || number(in: candidate, forKey: kCGWindowSharingState)?.uint32Value !=
              CGWindowSharingType.none.rawValue,
          let windowID = number(in: candidate, forKey: kCGWindowNumber)?.uint32Value,
          let boundsDictionary = candidate[kCGWindowBounds as String] as? [String: Any],
          let bounds = CGRect(dictionaryRepresentation: boundsDictionary as CFDictionary),
          bounds.width >= 2,
          bounds.height >= 2
    else {
        return nil
    }
    return (windowID, bounds)
}

func selectFrontmostWindow(excludedBundleIdentifier: String) -> Result<SelectedWindow, AppSnapFailure> {
    guard let application = NSWorkspace.shared.frontmostApplication, !application.isTerminated else {
        return .failure(
            AppSnapFailure(
                code: "no_frontmost_application",
                message: "There is no frontmost application to capture."
            )
        )
    }

    if application.bundleIdentifier == excludedBundleIdentifier {
        return .failure(excludedFrontmostApplicationFailure)
    }

    guard let windowInfo = onScreenWindowInfo() else {
        return .failure(windowListUnavailableFailure)
    }

    // Multi-window apps expose untitled auxiliary layer-0 windows above the document window, so prefer the frontmost titled window.
    var chosen: (windowID: CGWindowID, bounds: CGRect, title: String?)?
    for candidate in windowInfo {
        guard number(in: candidate, forKey: kCGWindowOwnerPID)?.int32Value == application.processIdentifier,
              let eligible = eligibleWindow(candidate)
        else {
            continue
        }

        let title = candidate[kCGWindowName as String] as? String
        if let title, !title.isEmpty {
            chosen = (eligible.windowID, eligible.bounds, title)
            break
        }
        if chosen == nil {
            chosen = (eligible.windowID, eligible.bounds, title)
        }
    }

    guard let chosen else {
        return .failure(
            AppSnapFailure(
                code: "no_eligible_window",
                message: "The frontmost application has no visible, shareable layer-0 window."
            )
        )
    }

    return .success(
        SelectedWindow(
            windowID: chosen.windowID,
            bounds: chosen.bounds,
            sourceAppName: application.localizedName,
            sourceBundleIdentifier: application.bundleIdentifier,
            sourceAppIconDataURL: appIconDataURL(for: application),
            sourceWindowTitle: chosen.title
        )
    )
}

/// `point` is in global CoreGraphics points. The overlay and floating panels are never the answer.
func pointWindow(under point: CGPoint) -> PointWindow? {
    // The on-screen list runs front to back.
    for candidate in onScreenWindowInfo() ?? [] {
        guard let window = eligibleWindow(candidate, mustBeShareable: knowsWhatIsShareable),
              window.bounds.contains(point),
              let owner = number(in: candidate, forKey: kCGWindowOwnerPID)?.int32Value
        else { continue }
        let application = NSRunningApplication(processIdentifier: owner)
        return PointWindow(
            windowID: window.windowID,
            bounds: window.bounds,
            processIdentifier: owner,
            appName: application?.localizedName,
            bundleIdentifier: application?.bundleIdentifier,
            title: candidate[kCGWindowName as String] as? String,
            appIconDataURL: application.flatMap(PointIcons.shared.dataURL),
            isPrivate: application?.bundleIdentifier.map(privatePointBundleIdentifiers.contains) ?? false
        )
    }
    return nil
}

/// Icons are drawn once per app: the pointer asks for the same few many times a second.
private final class PointIcons {
    static let shared = PointIcons()
    private var icons: [pid_t: String?] = [:]
    private let lock = NSLock()

    func dataURL(for application: NSRunningApplication) -> String? {
        lock.lock()
        defer { lock.unlock() }
        if let known = icons[application.processIdentifier] { return known }
        let icon = appIconDataURL(for: application)
        icons[application.processIdentifier] = icon
        return icon
    }
}

func listVisibleWindows(
    excludedBundleIdentifier: String
) -> Result<[WindowListEntry], AppSnapFailure> {
    guard let windowInfo = onScreenWindowInfo() else {
        return .failure(windowListUnavailableFailure)
    }

    var entries: [WindowListEntry] = []
    var loadedIconKeys = Set<String>()
    var iconDataURLByKey: [String: String] = [:]
    for candidate in windowInfo {
        if entries.count >= maximumListedWindows {
            break
        }
        guard let eligible = eligibleWindow(candidate),
              let ownerPID = number(in: candidate, forKey: kCGWindowOwnerPID)?.int32Value
        else {
            continue
        }

        let application = NSRunningApplication(processIdentifier: ownerPID)
        let bundleIdentifier = application?.bundleIdentifier
        guard bundleIdentifier != excludedBundleIdentifier else {
            continue
        }

        let title = candidate[kCGWindowName as String] as? String
        let iconKey = bundleIdentifier ?? "pid:\(ownerPID)"
        if loadedIconKeys.insert(iconKey).inserted,
           let application,
           let iconDataURL = appIconDataURL(for: application) {
            iconDataURLByKey[iconKey] = iconDataURL
        }

        entries.append(
            WindowListEntry(
                windowID: eligible.windowID,
                appName: application?.localizedName,
                bundleIdentifier: bundleIdentifier,
                windowTitle: title,
                appIconDataURL: iconDataURLByKey[iconKey]
            )
        )
    }
    return .success(entries)
}

func selectWindow(
    withID windowID: CGWindowID,
    excludedBundleIdentifier: String
) -> Result<SelectedWindow, AppSnapFailure> {
    guard let windowInfo = onScreenWindowInfo() else {
        return .failure(windowListUnavailableFailure)
    }

    for candidate in windowInfo {
        guard number(in: candidate, forKey: kCGWindowNumber)?.uint32Value == windowID else {
            continue
        }
        guard let eligible = eligibleWindow(candidate),
              let ownerPID = number(in: candidate, forKey: kCGWindowOwnerPID)?.int32Value,
              let application = NSRunningApplication(processIdentifier: ownerPID)
        else {
            return .failure(
                AppSnapFailure(
                    code: "window_not_eligible",
                    message: "The requested window is no longer visible or shareable."
                )
            )
        }
        if application.bundleIdentifier == excludedBundleIdentifier {
            return .failure(excludedFrontmostApplicationFailure)
        }

        return .success(
            SelectedWindow(
                windowID: windowID,
                bounds: eligible.bounds,
                sourceAppName: application.localizedName,
                sourceBundleIdentifier: application.bundleIdentifier,
                sourceAppIconDataURL: appIconDataURL(for: application),
                sourceWindowTitle: candidate[kCGWindowName as String] as? String
            )
        )
    }

    return .failure(
        AppSnapFailure(
            code: "window_unavailable",
            message: "The requested window disappeared before it could be captured."
        )
    )
}

private func backingScale(for windowBounds: CGRect) -> CGFloat {
    var displayCount: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &displayCount) == .success, displayCount > 0 else {
        return 2
    }

    var displays = Array(repeating: CGDirectDisplayID(), count: Int(displayCount))
    guard CGGetActiveDisplayList(displayCount, &displays, &displayCount) == .success else {
        return 2
    }

    var bestIntersectionArea: CGFloat = 0
    var bestScale: CGFloat = 2
    for display in displays.prefix(Int(displayCount)) {
        let displayBounds = CGDisplayBounds(display)
        let intersection = displayBounds.intersection(windowBounds)
        let area = max(0, intersection.width) * max(0, intersection.height)
        guard area > bestIntersectionArea, displayBounds.width > 0 else {
            continue
        }
        bestIntersectionArea = area
        bestScale = CGFloat(CGDisplayPixelsWide(display)) / displayBounds.width
    }
    return max(1, bestScale)
}

final class OneFrameWindowCapture {
    typealias Completion = (Result<CGImage, AppSnapFailure>) -> Void
    private let selectedWindow: SelectedWindow
    private let completion: Completion
    private let completionLock = NSLock()
    private var stream: WindowFrameStream?
    private var completed = false

    init(selectedWindow: SelectedWindow, completion: @escaping Completion) {
        self.selectedWindow = selectedWindow
        self.completion = completion
    }

    func start() {
        DispatchQueue.global().asyncAfter(deadline: .now() + captureTimeoutSeconds) { [weak self] in
            self?.finish(.failure(AppSnapFailure(code: "capture_timed_out", message: "Timed out while capturing the window.")))
        }

        if #available(macOS 14.0, *) {
            captureImage()
        } else {
            startLegacyStream()
        }
    }

    @available(macOS 14.0, *)
    private func captureImage() {
        SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { [weak self] content, error in
            guard let self else { return }
            guard let window = content?.windows.first(where: { $0.windowID == self.selectedWindow.windowID }) else {
                self.finish(.failure(AppSnapFailure(code: "target_unavailable", message: error?.localizedDescription ?? "The selected window is no longer available.")))
                return
            }
            let size = window.frame.size
            guard size.width >= 2, size.height >= 2 else {
                self.finish(.failure(AppSnapFailure(code: "invalid_window_dimensions", message: "The selected window has no capturable area.")))
                return
            }
            let scale = min(backingScale(for: self.selectedWindow.bounds), 8_192 / max(size.width, size.height))
            let configuration = SCStreamConfiguration()
            configuration.width = max(2, Int((size.width * scale).rounded()))
            configuration.height = max(2, Int((size.height * scale).rounded()))
            configuration.pixelFormat = kCVPixelFormatType_32BGRA
            configuration.scalesToFit = true
            configuration.showsCursor = false
            configuration.colorSpaceName = CGColorSpace.sRGB as CFString

            self.completionLock.lock()
            let shouldCapture = !self.completed
            self.completionLock.unlock()
            guard shouldCapture else { return }
            SCScreenshotManager.captureImage(
                contentFilter: SCContentFilter(desktopIndependentWindow: window),
                configuration: configuration
            ) { [weak self] image, error in
                if let image, error == nil {
                    self?.finish(.success(image))
                } else {
                    self?.finish(.failure(AppSnapFailure(
                        code: "capture_failed",
                        message: error?.localizedDescription ?? "The selected window did not deliver an image."
                    )))
                }
            }
        }
    }

    private func startLegacyStream() {
        let stream = WindowFrameStream(windowID: selectedWindow.windowID, scaleFactor: backingScale(for: selectedWindow.bounds)) { [weak self] sample in
            guard let self, let pixels = sample.imageBuffer else { return }
            let image = CIImage(cvPixelBuffer: pixels)
            let context = CIContext(options: [.cacheIntermediates: false])
            guard let cgImage = context.createCGImage(image, from: image.extent) else {
                self.finish(.failure(AppSnapFailure(code: "frame_conversion_failed", message: "Could not convert the captured frame.")))
                return
            }
            self.stopLegacyStream(with: cgImage)
        } onFailure: { [weak self] failure in
            self?.finish(.failure(failure))
        }
        completionLock.lock()
        guard !completed else { completionLock.unlock(); return }
        self.stream = stream
        stream.start()
        completionLock.unlock()
    }

    private func stopLegacyStream(with image: CGImage) {
        completionLock.lock()
        let active = stream
        stream = nil
        completionLock.unlock()
        active?.stop { [weak self] result in
            switch result {
            case let .failure(error):
                self?.finish(.failure(AppSnapFailure(code: "capture_stop_failed", message: error.localizedDescription)))
            case .success:
                self?.finish(.success(image))
            }
        }
    }

    private func finish(_ result: Result<CGImage, AppSnapFailure>) {
        completionLock.lock()
        guard !completed else { completionLock.unlock(); return }
        completed = true
        let active = stream
        stream = nil
        completionLock.unlock()
        active?.stop()
        completion(result)
    }
}

private func resizedImage(_ image: CGImage, width: Int, height: Int) -> CGImage? {
    guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(
              data: nil,
              width: width,
              height: height,
              bitsPerComponent: 8,
              bytesPerRow: 0,
              space: colorSpace,
              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
          )
    else {
        return nil
    }

    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    return context.makeImage()
}

func encodePNGUnderAttachmentLimit(_ image: CGImage) throws -> Data {
    var currentImage = image

    for _ in 0..<20 {
        let bitmap = NSBitmapImageRep(cgImage: currentImage)
        guard let data = bitmap.representation(using: .png, properties: [:]) else {
            throw AppSnapFailure(
                code: "png_encoding_failed",
                message: "Could not encode the captured window as PNG."
            )
        }
        if data.count < maximumPNGByteCount {
            return data
        }

        let byteRatio = Double(maximumPNGByteCount - 1) / Double(data.count)
        let scale = min(0.82, max(0.25, sqrt(byteRatio) * 0.9))
        let width = max(1, Int((Double(currentImage.width) * scale).rounded(.down)))
        let height = max(1, Int((Double(currentImage.height) * scale).rounded(.down)))
        guard width < currentImage.width || height < currentImage.height,
              let nextImage = resizedImage(currentImage, width: width, height: height)
        else {
            break
        }
        currentImage = nextImage
    }

    throw AppSnapFailure(
        code: "png_too_large",
        message: "The captured window could not be reduced below the 10 MiB image limit."
    )
}

func preparePrivateOutputDirectory(_ directory: URL) throws {
    do {
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o700],
            ofItemAtPath: directory.path
        )
    } catch {
        throw AppSnapFailure(
            code: "output_directory_unavailable",
            message: "Could not prepare the private capture directory: \(error.localizedDescription)"
        )
    }
}

func writePrivatePNG(_ data: Data, id: String, to directory: URL) throws -> (path: String, name: String) {
    let name = "appsnap-\(id).png"
    let destination = directory.appendingPathComponent(name, isDirectory: false)
    do {
        try data.write(to: destination, options: .atomic)
        try FileManager.default.setAttributes(
            [.posixPermissions: 0o600],
            ofItemAtPath: destination.path
        )
        return (destination.path, name)
    } catch {
        try? FileManager.default.removeItem(at: destination)
        throw AppSnapFailure(
            code: "output_write_failed",
            message: "Could not write the captured PNG: \(error.localizedDescription)"
        )
    }
}

final class AppSnapCaptureCoordinator {
    private let emitter: NDJSONEmitter
    private let outputDirectory: URL
    private let excludedBundleIdentifier: String
    private let captureFeedback = AppSnapCaptureFeedback()
    private let queue = DispatchQueue(label: "dev.synara.appsnap.capture")
    private var activeCapture: OneFrameWindowCapture?

    init(
        emitter: NDJSONEmitter,
        outputDirectory: URL,
        excludedBundleIdentifier: String
    ) {
        self.emitter = emitter
        self.outputDirectory = outputDirectory
        self.excludedBundleIdentifier = excludedBundleIdentifier
    }

    func handleGesture() {
        queue.async { [weak self] in
            guard let self else { return }
            // Resolve the target before notifying Electron so a focus response to `triggered` cannot change which application is captured.
            let selection = DispatchQueue.main.sync {
                selectFrontmostWindow(excludedBundleIdentifier: self.excludedBundleIdentifier)
            }
            self.beginCapture(selection: selection)
        }
    }

    func handleListWindows(requestId: String) {
        queue.async { [weak self] in
            guard let self else { return }
            let result = DispatchQueue.main.sync {
                listVisibleWindows(excludedBundleIdentifier: self.excludedBundleIdentifier)
            }
            switch result {
            case let .failure(failure):
                self.emitter.emitError(
                    failure,
                    capturedAt: appSnapTimestamp(),
                    requestId: requestId
                )
            case let .success(windows):
                self.emitter.emitWindows(
                    requestId: requestId,
                    windows: windows.map { entry in
                        var payload: [String: Any] = [
                            "windowId": entry.windowID,
                            "appName": entry.appName ?? NSNull(),
                            "bundleIdentifier": entry.bundleIdentifier ?? NSNull(),
                            "windowTitle": entry.windowTitle ?? NSNull(),
                        ]
                        if let appIconDataURL = entry.appIconDataURL {
                            payload["appIconDataUrl"] = appIconDataURL
                        }
                        return payload
                    }
                )
            }
        }
    }

    func handleCaptureWindow(windowID: CGWindowID, requestId: String) {
        queue.async { [weak self] in
            guard let self else { return }
            let selection = DispatchQueue.main.sync {
                selectWindow(
                    withID: windowID,
                    excludedBundleIdentifier: self.excludedBundleIdentifier
                )
            }
            self.beginCapture(selection: selection, requestedID: requestId)
        }
    }

    private func beginCapture(
        selection: Result<SelectedWindow, AppSnapFailure>,
        requestedID: String? = nil
    ) {
        let id = requestedID ?? UUID().uuidString.lowercased()
        let capturedAt = appSnapTimestamp()

        guard activeCapture == nil else {
            emitter.emitError(
                AppSnapFailure(
                    code: "capture_in_progress",
                    message: "A previous AppSnap capture is still in progress."
                ),
                capturedAt: capturedAt,
                id: id
            )
            return
        }
        emitter.emitTriggered(id: id, capturedAt: capturedAt)

        guard case let .success(selectedWindow) = selection else {
            if case let .failure(failure) = selection {
                emitter.emitError(failure, capturedAt: capturedAt, id: id)
            }
            return
        }

        guard CGPreflightScreenCaptureAccess() else {
            emitter.emitError(
                AppSnapFailure(
                    code: "screen-recording-required",
                    message: "Screen Recording permission is required to capture a window."
                ),
                capturedAt: capturedAt,
                id: id
            )
            return
        }

        let capture = OneFrameWindowCapture(selectedWindow: selectedWindow) { [weak self] result in
            self?.queue.async {
                self?.completeCapture(
                    result,
                    selectedWindow: selectedWindow,
                    id: id,
                    capturedAt: appSnapTimestamp()
                )
            }
        }
        activeCapture = capture
        capture.start()
    }

    private func completeCapture(
        _ result: Result<CGImage, AppSnapFailure>,
        selectedWindow: SelectedWindow,
        id: String,
        capturedAt: String
    ) {
        switch result {
        case let .failure(failure):
            emitter.emitError(failure, capturedAt: capturedAt, id: id)
            activeCapture = nil
        case let .success(image):
            do {
                let png = try encodePNGUnderAttachmentLimit(image)
                let file = try writePrivatePNG(png, id: id, to: outputDirectory)
                DispatchQueue.main.async { [self] in
                    captureFeedback.play(for: selectedWindow.bounds) { [self] in
                        queue.async { [self] in
                            emitter.emitCaptured(
                                id: id,
                                capturedAt: capturedAt,
                                path: file.path,
                                name: file.name,
                                sourceAppName: selectedWindow.sourceAppName,
                                sourceBundleIdentifier: selectedWindow.sourceBundleIdentifier,
                                sourceAppIconDataURL: selectedWindow.sourceAppIconDataURL,
                                sourceWindowTitle: selectedWindow.sourceWindowTitle
                            )
                            activeCapture = nil
                        }
                    }
                }
            } catch let failure as AppSnapFailure {
                emitter.emitError(failure, capturedAt: capturedAt, id: id)
                activeCapture = nil
            } catch {
                emitter.emitError(
                    AppSnapFailure(
                        code: "capture_processing_failed",
                        message: "Could not process the captured window: \(error.localizedDescription)"
                    ),
                    capturedAt: capturedAt,
                    id: id
                )
                activeCapture = nil
            }
        }
    }
}
