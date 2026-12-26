import AppKit
import Darwin
import Foundation

let emitter = NDJSONEmitter()

do {
    let options = try AppSnapOptions.parse(Array(CommandLine.arguments.dropFirst()))
    switch options.mode {
    case let .checkPermissions(selectedPermissions):
        emitter.emitPermissions(preflightAppSnapPermissions(selectedPermissions))
    case let .requestPermissions(selectedPermissions, appPath):
        try MainActor.assumeIsolated { try ensurePermissionSetupAppRegistration(appPath: appPath) }
        emitter.emitPermissions(requestAppSnapPermissions(selectedPermissions))
    case let .preparePermissionSetup(selectedPermissions, appPath):
        try MainActor.assumeIsolated { try ensurePermissionSetupAppRegistration(appPath: appPath) }
        emitter.emitPermissions(preflightAppSnapPermissions(selectedPermissions))
    case .releaseHeldInput:
        emitter.emit(releaseHeldInputEvents())
    case let .watch(outputDirectory, excludedBundleIdentifier, externalTrigger):
        _ = umask(0o077)
        try preparePrivateOutputDirectory(outputDirectory)
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let coordinator = AppSnapCaptureCoordinator(
            emitter: emitter,
            outputDirectory: outputDirectory,
            excludedBundleIdentifier: excludedBundleIdentifier
        )
        let parentProcessMonitor = ParentProcessMonitor()
        parentProcessMonitor.start()

        let requestListener = ExternalTriggerListener(
            emitter: emitter,
            emitsReady: externalTrigger
        ) {
            coordinator.handleGesture()
        } onListWindows: { requestId in
            coordinator.handleListWindows(requestId: requestId)
        } onCaptureWindow: { requestId, windowID in
            coordinator.handleCaptureWindow(windowID: windowID, requestId: requestId)
        }
        requestListener.start()

        let gestureSource: AnyObject
        if externalTrigger {
            gestureSource = requestListener
        } else {
            let monitor = OptionChordMonitor(emitter: emitter) {
                coordinator.handleGesture()
            }
            monitor.start()
            gestureSource = monitor
        }

        withExtendedLifetime((coordinator, gestureSource, requestListener, parentProcessMonitor)) {
            NSApplication.shared.run()
        }
    case .shield:
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let (controller, requestListener, parentProcessMonitor): (
            ActivationShieldController, ShieldCommandListener, ParentProcessMonitor
        ) = MainActor.assumeIsolated {
            let controller = ActivationShieldController(emitter: emitter)
            controller.start()
            let requestListener = ShieldCommandListener(
                emitter: emitter,
                controller: controller
            )
            let parentProcessMonitor = ParentProcessMonitor()
            parentProcessMonitor.start()
            requestListener.start()
            return (controller, requestListener, parentProcessMonitor)
        }

        withExtendedLifetime((controller, requestListener, parentProcessMonitor)) {
            NSApplication.shared.run()
        }
    case let .computerFrames(windowID, ownerPID, socketPath):
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let tap = ComputerFrameTap(
            emitter: emitter,
            windowID: windowID,
            ownerPID: ownerPID,
            socketPath: socketPath
        )
        let parentProcessMonitor = ParentProcessMonitor()
        parentProcessMonitor.start(onParentExit: tap.stop)

        signal(SIGTERM, SIG_IGN)
        let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        terminationSource.setEventHandler { tap.stop() }
        terminationSource.resume()
        tap.start()

        withExtendedLifetime((tap, parentProcessMonitor, terminationSource)) {
            NSApplication.shared.run()
        }
    case .escapeMonitor:
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let parentProcessMonitor = ParentProcessMonitor()
        parentProcessMonitor.start()

        let monitor = EscapeKillSwitchMonitor(emitter: emitter) {
            emitter.emitEscape(capturedAt: appSnapTimestamp())
        }
        monitor.start()

        let commandListener = EscapeCommandListener(emitter: emitter) { armed in
            monitor.setArmed(armed)
        }
        commandListener.start()

        withExtendedLifetime((monitor, commandListener, parentProcessMonitor)) {
            RunLoop.main.run()
        }
    case .island:
        guard #available(macOS 13.0, *) else {
            throw AppSnapFailure(code: "unsupported_os", message: "The notch island needs macOS 13 or later.")
        }
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let (controller, commandListener, parentProcessMonitor): (
            NotchIslandController, NotchIslandCommandListener, ParentProcessMonitor
        ) = MainActor.assumeIsolated {
            let controller = NotchIslandController(emitter: emitter)
            controller.start()
            let commandListener = NotchIslandCommandListener(emitter: emitter, controller: controller)
            let parentProcessMonitor = ParentProcessMonitor()
            parentProcessMonitor.start()
            commandListener.start()
            return (controller, commandListener, parentProcessMonitor)
        }

        // NSApplication.run() dispatches the pointer events the island's
        // buttons and hover need; a bare RunLoop never delivers them.
        withExtendedLifetime((controller, commandListener, parentProcessMonitor)) {
            NSApplication.shared.run()
        }
    case let .point(outputDirectory, privateBundleIdentifiers):
        // With neither permission a click could hand over nothing, so it is left to the app below.
        guard AXIsProcessTrusted() || CGPreflightScreenCaptureAccess() else { exit(EXIT_SUCCESS) }
        _ = umask(0o077)
        privatePointBundleIdentifiers = privateBundleIdentifiers
        PointLookup.limitWaiting()
        try preparePrivateOutputDirectory(outputDirectory)
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let overlay = PointOverlay(emitter: emitter, outputDirectory: outputDirectory)
        overlay.start()
        let parentProcessMonitor = ParentProcessMonitor()
        parentProcessMonitor.start()
        FileHandle.standardInput.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty { exit(EXIT_SUCCESS) }
            let commands = String(decoding: data, as: UTF8.self).split(separator: "\n").map(String.init)
            DispatchQueue.main.async { commands.forEach(overlay.handle) }
        }
        emitter.emitReady()

        withExtendedLifetime((overlay, parentProcessMonitor)) {
            NSApplication.shared.run()
        }
    case .listAudioInputs:
        emitter.emit(["type": "audio-inputs", "devices": listAudioInputDevices()])
    case let .audioLevel(sources, inputDeviceUID):
        let meter = AudioLevelMeter(emitter: emitter, sources: sources, inputDeviceUID: inputDeviceUID)
        let parentProcessMonitor = ParentProcessMonitor()
        parentProcessMonitor.start()

        signal(SIGTERM, SIG_IGN)
        let terminationSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        terminationSource.setEventHandler {
            meter.stop()
            exit(EXIT_SUCCESS)
        }
        terminationSource.resume()

        try meter.start()

        withExtendedLifetime((meter, parentProcessMonitor, terminationSource)) {
            RunLoop.main.run()
        }
    case let .permissionGuide(pane, appPath, appName):
        try MainActor.assumeIsolated { try ensurePermissionSetupAppRegistration(appPath: appPath) }
        _ = NSApplication.shared.setActivationPolicy(.accessory)

        let (coach, parentProcessMonitor): (GrantCoach, ParentProcessMonitor) = MainActor.assumeIsolated {
            let coach = GrantCoach(
                appName: appName,
                appPath: appPath,
                pane: pane
            )
            let parentProcessMonitor = ParentProcessMonitor()
            parentProcessMonitor.start()
            coach.present(
                onGranted: {
                    emitter.emitPermissionGuide(state: "granted")
                    exit(0)
                },
                onDismissed: {
                    emitter.emitPermissionGuide(state: "closed")
                    exit(0)
                }
            )
            return (coach, parentProcessMonitor)
        }

        FileHandle.standardInput.readabilityHandler = { handle in
            let data = handle.availableData
            if data.isEmpty {
                FileHandle.standardInput.readabilityHandler = nil
                return
            }
            let line = String(data: data, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard line == "close" else { return }
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    coach.dismissFromEscape()
                }
            }
        }

        // NSApplication.run() is what pumps NSEvents; a bare RunLoop.main.run()
        // never dispatches mouse events, which left the drag chip dead.
        withExtendedLifetime((coach, parentProcessMonitor)) {
            NSApplication.shared.run()
        }
    }
} catch let failure as AppSnapFailure {
    emitter.emitError(failure, capturedAt: appSnapTimestamp())
    exit(EX_USAGE)
} catch {
    emitter.emitError(
        AppSnapFailure(
            code: "helper_failed",
            message: error.localizedDescription
        ),
        capturedAt: appSnapTimestamp()
    )
    exit(EXIT_FAILURE)
}
