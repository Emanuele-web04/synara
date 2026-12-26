import CoreGraphics
import Foundation

struct AppSnapFailure: Error {
    let code: String
    let message: String
}

enum AppSnapMode {
    case checkPermissions(Set<AppSnapPermission>)
    case requestPermissions(Set<AppSnapPermission>, appPath: String)
    case preparePermissionSetup(Set<AppSnapPermission>, appPath: String)
    case releaseHeldInput
    case permissionGuide(pane: String, appPath: String, appName: String)
    case watch(
        outputDirectory: URL,
        excludedBundleIdentifier: String,
        externalTrigger: Bool
    )
    case computerFrames(
        windowID: CGWindowID,
        ownerPID: pid_t?,
        socketPath: String
    )
    case escapeMonitor
    case shield
    case audioLevel(sources: Set<AudioLevelSource>, inputDeviceUID: String?)
    case listAudioInputs
    /// Long-running notch island host: reads JSON-per-line snapshots on stdin
    /// and draws them at the notch (or a top-center pill). Emits `ready`,
    /// `island-placement`, `island-open-thread`, `island-open-app`, `error`.
    case island
    case point(outputDirectory: URL, privateBundleIdentifiers: Set<String>)
}

struct AppSnapOptions {
    let mode: AppSnapMode

    static func parse(_ arguments: [String]) throws -> AppSnapOptions {
        var requestedMode: String?
        var outputDirectory: String?
        var excludedBundleIdentifier: String?
        var externalTrigger = false
        var permissions = Set<AppSnapPermission>()
        var guidePane: String?
        var guideAppPath: String?
        var guideAppName: String?
        var frameWindowID: String?
        var frameSocketPath: String?
        var frameOwnerPID: String?
        var audioSources = Set<AudioLevelSource>()
        var inputDeviceUID: String?
        var privateBundleIdentifiers = Set<String>()
        var index = 0

        func readValue(_ flag: String, _ what: String) throws -> String {
            index += 1
            guard index < arguments.count else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "\(flag) requires \(what)."
                )
            }
            return arguments[index]
        }

        func rejectWatchArguments(_ message: String) throws {
            guard outputDirectory == nil, excludedBundleIdentifier == nil, !externalTrigger else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: message
                )
            }
        }

        while index < arguments.count {
            let argument = arguments[index]
            switch argument {
            case "--check-permissions", "--request-permissions", "--prepare-permission-setup", "--release-held-input", "--watch", "--permission-guide", "--computer-frames", "--escape-monitor", "--shield", "--audio-level", "--list-audio-inputs", "--island", "--point":
                guard requestedMode == nil else {
                    throw AppSnapFailure(
                        code: "invalid_arguments",
                        message: "Choose exactly one helper mode."
                    )
                }
                requestedMode = argument
            case "--output-dir":
                outputDirectory = try readValue("--output-dir", "a path")
            case "--excluded-bundle-id":
                excludedBundleIdentifier = try readValue("--excluded-bundle-id", "a bundle identifier")
            case "--external-trigger":
                externalTrigger = true
            case "--permission":
                let value = try readValue("--permission", "a value")
                guard let permission = AppSnapPermission(rawValue: value) else {
                    throw AppSnapFailure(
                        code: "invalid_arguments",
                        message: "--permission requires accessibility, inputMonitoring, or screenRecording."
                    )
                }
                permissions.insert(permission)
            case "--pane":
                guidePane = try readValue("--pane", "a value")
            case "--app-path":
                guideAppPath = try readValue("--app-path", "a path")
            case "--app-name":
                guideAppName = try readValue("--app-name", "a value")
            case "--window-id":
                frameWindowID = try readValue("--window-id", "a window number")
            case "--out":
                frameSocketPath = try readValue("--out", "a socket path")
            case "--source":
                let value = try readValue("--source", "a value")
                guard let source = AudioLevelSource(rawValue: value) else {
                    throw AppSnapFailure(
                        code: "invalid_arguments",
                        message: "--source requires system or microphone."
                    )
                }
                audioSources.insert(source)
            case "--input-device":
                let value = try readValue("--input-device", "a device UID")
                guard !value.isEmpty, value.count <= 512 else {
                    throw AppSnapFailure(code: "invalid_arguments", message: "--input-device requires a device UID.")
                }
                inputDeviceUID = value
            case "--private-bundle-id":
                privateBundleIdentifiers.insert(try readValue("--private-bundle-id", "a bundle identifier"))
            case "--pid":
                frameOwnerPID = try readValue("--pid", "a process identifier")
            default:
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "Unknown argument: \(argument)"
                )
            }
            index += 1
        }

        let usesSetupAppPath = requestedMode == "--request-permissions" || requestedMode == "--prepare-permission-setup"
        if requestedMode != "--permission-guide",
           guidePane != nil || guideAppName != nil || (guideAppPath != nil && !usesSetupAppPath) {
            throw AppSnapFailure(code: "invalid_arguments", message: "Guide metadata is only used by the permission guide.")
        }
        if requestedMode != "--computer-frames",
           frameWindowID != nil || frameSocketPath != nil || frameOwnerPID != nil {
            throw AppSnapFailure(code: "invalid_arguments", message: "Frame arguments are only used by the computer frames mode.")
        }
        if requestedMode != "--audio-level", !audioSources.isEmpty {
            throw AppSnapFailure(code: "invalid_arguments", message: "--source is only used by the audio level mode.")
        }
        if inputDeviceUID != nil, requestedMode != "--audio-level" || !audioSources.contains(.microphone) {
            throw AppSnapFailure(code: "invalid_arguments", message: "--input-device is only used with --audio-level --source microphone.")
        }
        if requestedMode != "--point", !privateBundleIdentifiers.isEmpty {
            throw AppSnapFailure(code: "invalid_arguments", message: "--private-bundle-id is only used by --point.")
        }
        switch requestedMode {
        case "--permission-guide":
            try rejectWatchArguments("The permission guide does not accept watch arguments.")
            guard permissions.isEmpty, let guidePane,
                  guidePane == "accessibility" || guidePane == "input-monitoring" || guidePane == "screen-recording",
                  let appPath = guideAppPath, appPath.hasPrefix("/"),
                  appPath.hasSuffix(".app"), FileManager.default.fileExists(atPath: appPath),
                  let appName = guideAppName, !appName.isEmpty, appName.count <= 256 else {
                throw AppSnapFailure(code: "invalid_arguments", message: "The permission guide requires --pane accessibility, input-monitoring, or screen-recording, the running app bundle, and its name.")
            }
            return AppSnapOptions(
                mode: .permissionGuide(pane: guidePane, appPath: appPath, appName: appName)
            )
        case "--check-permissions":
            try rejectWatchArguments("Permission checks do not accept watch arguments.")
            return AppSnapOptions(mode: .checkPermissions(
                permissions.isEmpty ? [.inputMonitoring, .screenRecording] : permissions
            ))
        case "--request-permissions":
            try rejectWatchArguments("Permission requests do not accept watch arguments.")
            guard let appPath = guideAppPath, appPath.hasPrefix("/"), appPath.hasSuffix(".app") else {
                throw AppSnapFailure(code: "permission_setup_bundle_unavailable", message: "Move this app to Applications and reopen it before granting access.")
            }
            return AppSnapOptions(mode: .requestPermissions(
                permissions.isEmpty ? [.inputMonitoring, .screenRecording] : permissions,
                appPath: appPath
            ))
        case "--prepare-permission-setup":
            try rejectWatchArguments("Permission setup does not accept watch arguments.")
            guard let appPath = guideAppPath, appPath.hasPrefix("/"), appPath.hasSuffix(".app") else {
                throw AppSnapFailure(code: "permission_setup_bundle_unavailable", message: "Move this app to Applications and reopen it before granting access.")
            }
            return AppSnapOptions(mode: .preparePermissionSetup(
                permissions.isEmpty ? [.inputMonitoring, .screenRecording] : permissions,
                appPath: appPath
            ))
        case "--release-held-input":
            try rejectWatchArguments("Held-input release does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--release-held-input does not accept permission selectors."
                )
            }
            return AppSnapOptions(mode: .releaseHeldInput)
        case "--watch":
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--watch does not accept permission selectors."
                )
            }
            guard let outputDirectory, !outputDirectory.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--watch requires --output-dir."
                )
            }
            guard let excludedBundleIdentifier, !excludedBundleIdentifier.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--watch requires --excluded-bundle-id."
                )
            }
            return AppSnapOptions(
                mode: .watch(
                    outputDirectory: URL(fileURLWithPath: outputDirectory).standardizedFileURL,
                    excludedBundleIdentifier: excludedBundleIdentifier,
                    externalTrigger: externalTrigger
                )
            )
        case "--escape-monitor":
            try rejectWatchArguments("The Escape monitor does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--escape-monitor does not accept permission selectors."
                )
            }
            return AppSnapOptions(mode: .escapeMonitor)
        case "--computer-frames":
            try rejectWatchArguments("Computer frames do not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--computer-frames does not accept permission selectors."
                )
            }
            guard let windowIDText = frameWindowID,
                  let windowID = CGWindowID(windowIDText), windowID > 0 else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--computer-frames requires --window-id with a window number."
                )
            }
            guard let socketPath = frameSocketPath,
                  socketPath.hasPrefix("/"),
                  socketPath.utf8.count < 104 else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--computer-frames requires --out with a unix socket path."
                )
            }
            var ownerPID: pid_t?
            if let pidText = frameOwnerPID {
                guard let pid = pid_t(pidText), pid > 0 else {
                    throw AppSnapFailure(
                        code: "invalid_arguments",
                        message: "--pid requires a process identifier."
                    )
                }
                ownerPID = pid
            }
            return AppSnapOptions(
                mode: .computerFrames(
                    windowID: windowID,
                    ownerPID: ownerPID,
                    socketPath: socketPath
                )
            )
        case "--shield":
            try rejectWatchArguments("The activation shield does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--shield does not accept permission selectors."
                )
            }
            return AppSnapOptions(mode: .shield)
        case "--audio-level":
            try rejectWatchArguments("The audio level reader does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--audio-level does not accept permission selectors."
                )
            }
            guard !audioSources.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--audio-level requires at least one --source system or microphone."
                )
            }
            return AppSnapOptions(mode: .audioLevel(sources: audioSources, inputDeviceUID: inputDeviceUID))
        case "--list-audio-inputs":
            try rejectWatchArguments("The audio input list does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--list-audio-inputs does not accept permission selectors."
                )
            }
            return AppSnapOptions(mode: .listAudioInputs)
        case "--island":
            try rejectWatchArguments("The notch island does not accept watch arguments.")
            guard permissions.isEmpty else {
                throw AppSnapFailure(
                    code: "invalid_arguments",
                    message: "--island does not accept permission selectors."
                )
            }
            return AppSnapOptions(mode: .island)
        case "--point":
            guard permissions.isEmpty, excludedBundleIdentifier == nil, !externalTrigger,
                  let outputDirectory, !outputDirectory.isEmpty
            else {
                throw AppSnapFailure(code: "invalid_arguments", message: "--point takes only --output-dir and --private-bundle-id.")
            }
            return AppSnapOptions(
                mode: .point(
                    outputDirectory: URL(fileURLWithPath: outputDirectory).standardizedFileURL,
                    privateBundleIdentifiers: privateBundleIdentifiers
                )
            )
        default:
            throw AppSnapFailure(
                code: "invalid_arguments",
                message: "Expected --check-permissions, --request-permissions, --prepare-permission-setup, --release-held-input, --watch, --permission-guide, --computer-frames, --escape-monitor, --shield, --audio-level, --list-audio-inputs, --island, or --point."
            )
        }
    }
}

func appSnapTimestamp() -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: Date())
}

final class NDJSONEmitter {
    private let lock = NSLock()

    func emit(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              var data = try? JSONSerialization.data(withJSONObject: payload)
        else {
            writeDiagnostic("Could not encode helper protocol event.")
            return
        }

        data.append(0x0A)
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardOutput.write(data)
    }

    func emitReady() {
        emit(["type": "ready"])
    }

    func emitTriggered(id: String, capturedAt: String) {
        emit([
            "type": "triggered",
            "id": id,
            "capturedAt": capturedAt,
        ])
    }

    func emitCaptured(
        id: String,
        capturedAt: String,
        path: String,
        name: String,
        sourceAppName: String?,
        sourceBundleIdentifier: String?,
        sourceAppIconDataURL: String?,
        sourceWindowTitle: String?
    ) {
        var payload: [String: Any] = [
            "type": "captured",
            "id": id,
            "capturedAt": capturedAt,
            "path": path,
            "name": name,
        ]
        if let sourceAppName, !sourceAppName.isEmpty {
            payload["sourceAppName"] = sourceAppName
        }
        if let sourceBundleIdentifier, !sourceBundleIdentifier.isEmpty {
            payload["sourceBundleIdentifier"] = sourceBundleIdentifier
        }
        if let sourceAppIconDataURL, !sourceAppIconDataURL.isEmpty {
            payload["sourceAppIconDataUrl"] = sourceAppIconDataURL
        }
        if let sourceWindowTitle, !sourceWindowTitle.isEmpty {
            payload["sourceWindowTitle"] = sourceWindowTitle
        }
        emit(payload)
    }

    func emitError(
        _ failure: AppSnapFailure,
        capturedAt: String,
        id: String? = nil,
        requestId: String? = nil
    ) {
        var payload: [String: Any] = [
            "type": "error",
            "code": failure.code,
            "message": failure.message,
            "capturedAt": capturedAt,
        ]
        if let id {
            payload["id"] = id
        }
        if let requestId {
            payload["requestId"] = requestId
        }
        emit(payload)
    }

    func emitWindows(requestId: String, windows: [[String: Any]]) {
        emit([
            "type": "windows",
            "requestId": requestId,
            "windows": windows,
        ])
    }

    func emitEscape(capturedAt: String) {
        emit([
            "type": "escape",
            "capturedAt": capturedAt,
        ])
    }

    func emitPhysicalInput(
        kind: String,
        pid: pid_t?,
        windowID: CGWindowID?,
        eventType: UInt32,
        sourceProcessID: Int64,
        sourceStateID: Int64,
        sourceTagged: Bool,
        modifierKey: Bool?,
        capturedAt: String
    ) {
        var payload: [String: Any] = [
            "type": "physical-input",
            "kind": kind,
            "eventType": eventType,
            "sourcePid": sourceProcessID,
            "sourceStateId": sourceStateID,
            "sourceTagged": sourceTagged,
            "capturedAt": capturedAt,
        ]
        if let pid { payload["pid"] = pid }
        if let windowID { payload["windowId"] = windowID }
        if let modifierKey { payload["modifierKey"] = modifierKey }
        emit(payload)
    }

    func emitEscapeMonitorState(armed: Bool, capturedAt: String) {
        emit([
            "type": "escape-monitor-state",
            "armed": armed,
            "capturedAt": capturedAt,
        ])
    }

    func emitPermissionGuide(state: String) {
        emit([
            "type": "permission-guide",
            "state": state,
        ])
    }

    func emitPermissions(_ permissions: AppSnapPermissionState) {
        var payload: [String: Any] = ["type": "permissions"]
        if let accessibility = permissions.accessibility {
            payload["accessibility"] = accessibility ? "granted" : "denied"
        }
        if let inputMonitoring = permissions.inputMonitoring {
            payload["inputMonitoring"] = inputMonitoring ? "granted" : "denied"
        }
        if let screenRecording = permissions.screenRecording {
            payload["screenRecording"] = screenRecording ? "granted" : "denied"
        }
        emit(payload)
    }

    private func writeDiagnostic(_ message: String) {
        guard let data = "[synara-appsnap-helper] \(message)\n".data(using: .utf8) else {
            return
        }
        lock.lock()
        defer { lock.unlock() }
        FileHandle.standardError.write(data)
    }
}
