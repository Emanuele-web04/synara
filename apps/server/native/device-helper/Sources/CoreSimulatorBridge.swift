// Private API is reached by name at runtime so the binary stays relocatable across Xcode installs and fails with a diagnosable error.

import Foundation
import IOSurface

enum SimulatorError: Error, CustomStringConvertible {
  case frameworkLoadFailed(String)
  case runtimeSymbolMissing(String)
  case serviceContextUnavailable(String)
  case deviceSetUnavailable(String)
  case deviceNotFound(String)
  case deviceNotBooted(String)
  case displayUnavailable(String)

  var description: String {
    switch self {
    case .frameworkLoadFailed(let detail): return "failed to load private framework: \(detail)"
    case .runtimeSymbolMissing(let detail): return "CoreSimulator runtime symbol missing: \(detail)"
    case .serviceContextUnavailable(let detail): return "CoreSimulator service context unavailable: \(detail)"
    case .deviceSetUnavailable(let detail): return "CoreSimulator device set unavailable: \(detail)"
    case .deviceNotFound(let udid): return "no simulator with udid \(udid)"
    case .deviceNotBooted(let udid): return "simulator \(udid) is not booted"
    case .displayUnavailable(let detail): return "simulator display unavailable: \(detail)"
    }
  }
}

func resolveDeveloperDirectory() -> String {
  if let override = ProcessInfo.processInfo.environment["DEVELOPER_DIR"], !override.isEmpty {
    return override
  }
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/xcode-select")
  process.arguments = ["-p"]
  let pipe = Pipe()
  process.standardOutput = pipe
  process.standardError = FileHandle.nullDevice
  do {
    try process.run()
  } catch {
    return "/Applications/Xcode.app/Contents/Developer"
  }
  let data = pipe.fileHandleForReading.readDataToEndOfFile()
  process.waitUntilExit()
  let path = String(data: data, encoding: .utf8)?
    .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  return path.isEmpty ? "/Applications/Xcode.app/Contents/Developer" : path
}

/// Xcode 27 beta 4 moved SimulatorKit to Contents/SharedFrameworks; try both paths so one helper spans stable and beta toolchains.
func simulatorKitCandidatePaths(developerDirectory: String) -> [String] {
  let contentsDirectory = (developerDirectory as NSString).deletingLastPathComponent
  return [
    developerDirectory + "/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit",
    contentsDirectory + "/SharedFrameworks/SimulatorKit.framework/SimulatorKit",
  ]
}

struct PrivateFrameworkHandles {
  let simulatorKit: UnsafeMutableRawPointer?
}

@discardableResult
func loadPrivateFrameworks(
  developerDirectory: String,
  requireSimulatorKit: Bool = true
) throws -> PrivateFrameworkHandles {
  let coreSimulator = "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator"
  if dlopen(coreSimulator, RTLD_NOW) == nil {
    let message = String(cString: dlerror())
    throw SimulatorError.frameworkLoadFailed("CoreSimulator (\(message))")
  }

  let simulatorKitPaths = simulatorKitCandidatePaths(developerDirectory: developerDirectory)
  var simulatorKit: UnsafeMutableRawPointer?
  var loadFailures: [String] = []
  for candidate in simulatorKitPaths {
    if let handle = dlopen(candidate, RTLD_NOW) {
      simulatorKit = handle
      break
    }
    loadFailures.append("\(candidate) (\(String(cString: dlerror())))")
  }
  if simulatorKit == nil && requireSimulatorKit {
    throw SimulatorError.frameworkLoadFailed(
      "SimulatorKit at " + loadFailures.joined(separator: ", "))
  }

  let accessibility =
    "/System/Library/PrivateFrameworks/AccessibilityPlatformTranslation.framework/AccessibilityPlatformTranslation"
  _ = dlopen(accessibility, RTLD_NOW)

  // The HID bridge re-derives the SimulatorKit path; pass it the same directory so an overridden DEVELOPER_DIR cannot diverge.
  setenv("SYNARA_DEVELOPER_DIR", developerDirectory, 1)

  return PrivateFrameworkHandles(simulatorKit: simulatorKit)
}

struct SimulatorDeviceSet {
  let handle: NSObject

  static func resolve(developerDirectory: String) throws -> SimulatorDeviceSet {
    guard let contextClass = NSClassFromString("SimServiceContext") as? NSObject.Type else {
      throw SimulatorError.runtimeSymbolMissing("SimServiceContext")
    }

    let contextSelector = NSSelectorFromString("sharedServiceContextForDeveloperDir:error:")
    typealias ContextFn = @convention(c) (
      AnyObject, Selector, NSString, AutoreleasingUnsafeMutablePointer<NSError?>
    ) -> AnyObject?
    guard let contextImp = contextClass.method(for: contextSelector) else {
      throw SimulatorError.runtimeSymbolMissing("sharedServiceContextForDeveloperDir:error:")
    }
    var contextError: NSError?
    let context = withUnsafeMutablePointer(to: &contextError) { pointer -> AnyObject? in
      unsafeBitCast(contextImp, to: ContextFn.self)(
        contextClass, contextSelector, developerDirectory as NSString,
        AutoreleasingUnsafeMutablePointer(pointer))
    }
    guard let context = context as? NSObject else {
      throw SimulatorError.serviceContextUnavailable(
        contextError?.localizedDescription ?? "unknown error")
    }

    let setSelector = NSSelectorFromString("defaultDeviceSetWithError:")
    typealias SetFn = @convention(c) (
      AnyObject, Selector, AutoreleasingUnsafeMutablePointer<NSError?>
    ) -> AnyObject?
    guard let setImp = context.method(for: setSelector) else {
      throw SimulatorError.runtimeSymbolMissing("defaultDeviceSetWithError:")
    }
    var setError: NSError?
    let deviceSet = withUnsafeMutablePointer(to: &setError) { pointer -> AnyObject? in
      unsafeBitCast(setImp, to: SetFn.self)(
        context, setSelector, AutoreleasingUnsafeMutablePointer(pointer))
    }
    guard let deviceSet = deviceSet as? NSObject else {
      throw SimulatorError.deviceSetUnavailable(setError?.localizedDescription ?? "unknown error")
    }

    return SimulatorDeviceSet(handle: deviceSet)
  }

  var devices: [SimulatorDevice] {
    guard let raw = handle.value(forKey: "devices") as? NSArray else {
      return []
    }
    return raw.compactMap { entry in
      (entry as AnyObject as? NSObject).map(SimulatorDevice.init(handle:))
    }
  }

  func device(udid: String) throws -> SimulatorDevice {
    let wanted = udid.lowercased()
    guard let match = devices.first(where: { $0.udid.lowercased() == wanted }) else {
      throw SimulatorError.deviceNotFound(udid)
    }
    return match
  }
}

struct SimulatorDevice {
  static let bootedState = 3

  let handle: NSObject

  var udid: String {
    if let uuid = handle.value(forKey: "UDID") as? NSUUID {
      return uuid.uuidString
    }
    return (handle.value(forKey: "UDID") as? String) ?? ""
  }

  var name: String { (handle.value(forKey: "name") as? String) ?? "" }
  var state: Int { (handle.value(forKey: "state") as? NSNumber)?.intValue ?? -1 }
  var isBooted: Bool { state == Self.bootedState }

  /// `lastBootedAt` changes on every boot; `bootSessionUUID` returns nil on CoreSimulator 26.x. Nil means cannot verify, never still valid.
  var bootIdentity: String? {
    let selector = NSSelectorFromString("lastBootedAt")
    guard handle.responds(to: selector),
      let value = handle.perform(selector)?.takeUnretainedValue() as? NSDate
    else { return nil }
    return String(value.timeIntervalSinceReferenceDate)
  }

  var runtimeIdentifier: String? {
    guard let runtime = handle.value(forKey: "runtime") as? NSObject else { return nil }
    return runtime.value(forKey: "identifier") as? String
  }

  var deviceTypeIdentifier: String? {
    guard let deviceType = handle.value(forKey: "deviceType") as? NSObject else { return nil }
    return deviceType.value(forKey: "identifier") as? String
  }

  var screenGeometry: (pointWidth: Int, pointHeight: Int, scale: Int)? {
    guard let deviceType = handle.value(forKey: "deviceType") as? NSObject,
      let size = deviceType.value(forKey: "mainScreenSize") as? NSValue,
      let scale = (deviceType.value(forKey: "mainScreenScale") as? NSNumber)?.intValue,
      scale > 0
    else {
      return nil
    }
    let pixels = size.sizeValue
    return (Int(pixels.width) / scale, Int(pixels.height) / scale, scale)
  }

  /// Devices publish several IO ports and an early-boot one can be renderable with no surface yet; pick the largest framebuffer.
  func mainDisplayDescriptor() throws -> NSObject {
    guard let renderable = NSProtocolFromString("SimDisplayIOSurfaceRenderable") else {
      throw SimulatorError.runtimeSymbolMissing("SimDisplayIOSurfaceRenderable")
    }
    guard let io = handle.value(forKey: "io") as? NSObject,
      let ports = io.value(forKey: "ioPorts") as? NSArray
    else {
      throw SimulatorError.displayUnavailable("device publishes no IO ports")
    }

    let descriptorSelector = NSSelectorFromString("descriptor")
    typealias DescriptorFn = @convention(c) (AnyObject, Selector) -> AnyObject?

    var best: NSObject?
    var bestArea = 0
    for port in ports {
      guard let port = port as AnyObject as? NSObject,
        let imp = port.method(for: descriptorSelector)
      else { continue }
      guard
        let descriptor = unsafeBitCast(imp, to: DescriptorFn.self)(port, descriptorSelector)
          as? NSObject,
        descriptor.conforms(to: renderable)
      else { continue }
      guard let surface = descriptor.currentFramebufferSurface() else { continue }
      let area = IOSurfaceGetWidth(surface) * IOSurfaceGetHeight(surface)
      if area > bestArea {
        bestArea = area
        best = descriptor
      }
    }

    guard let descriptor = best else {
      throw SimulatorError.displayUnavailable("no renderable display with a framebuffer")
    }
    return descriptor
  }
}

extension NSObject {
  func currentFramebufferSurface() -> IOSurfaceRef? {
    let selector = NSSelectorFromString("framebufferSurface")
    guard responds(to: selector),
      let unmanaged = perform(selector)
    else {
      return nil
    }
    let value = unmanaged.takeUnretainedValue()
    guard CFGetTypeID(value) == IOSurfaceGetTypeID() else {
      return nil
    }
    return unsafeBitCast(value, to: IOSurfaceRef.self)
  }
}
