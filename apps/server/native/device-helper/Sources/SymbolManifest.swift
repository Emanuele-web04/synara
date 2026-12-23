import Foundation

enum HelperCapability: String, CaseIterable {
  case framebuffer
  case hid
  case accessibility
  case encoder
}

enum SymbolKind {
  case objcClass
  case objcProtocol
  case simulatorKitFunction
  case processFunction
  case selector(onClass: String)
  case protocolSelector(onProtocol: String)
}

enum HIDTransportKind {
  case indigo
  case dtuhid
}

struct RuntimeSymbol {
  let name: String
  let kind: SymbolKind
  let capability: HelperCapability
  let purpose: String
  /// Xcode 27 still ships the Indigo builders; passing a probe on them is how input looked healthy while every event was dropped.
  var transport: HIDTransportKind? = nil
}

enum SymbolManifest {
  static let all: [RuntimeSymbol] = [
    RuntimeSymbol(
      name: "SimServiceContext", kind: .objcClass, capability: .framebuffer,
      purpose: "entry point to CoreSimulator"),
    RuntimeSymbol(
      name: "sharedServiceContextForDeveloperDir:error:",
      kind: .selector(onClass: "SimServiceContext"), capability: .framebuffer,
      purpose: "opens the service context for the active Xcode"),
    RuntimeSymbol(
      name: "SimDevice", kind: .objcClass, capability: .framebuffer,
      purpose: "a simulator device"),
    RuntimeSymbol(
      name: "SimDisplayIOSurfaceRenderable", kind: .objcProtocol, capability: .framebuffer,
      purpose: "identifies the display port that exposes a framebuffer"),
    RuntimeSymbol(
      name: "framebufferSurface",
      kind: .protocolSelector(onProtocol: "SimDisplayIOSurfaceRenderable"),
      capability: .framebuffer, purpose: "reads the current framebuffer IOSurface"),
    RuntimeSymbol(
      name: "registerCallbackWithUUID:damageRectanglesCallback:",
      kind: .protocolSelector(onProtocol: "SimDisplayRenderable"),
      capability: .framebuffer, purpose: "delivers the display updates that drive the stream"),

    RuntimeSymbol(
      name: "lastBootedAt", kind: .selector(onClass: "SimDevice"), capability: .hid,
      purpose: "per-boot identity; detects an externally rebooted simulator whose "
        + "HID client would otherwise swallow input silently"),
    RuntimeSymbol(
      name: "IndigoHIDMessageForButton", kind: .simulatorKitFunction, capability: .hid,
      purpose: "builds hardware button events", transport: .indigo),
    RuntimeSymbol(
      name: "IndigoHIDMessageForKeyboardArbitrary", kind: .simulatorKitFunction, capability: .hid,
      purpose: "builds key events from USB HID usage codes", transport: .indigo),
    RuntimeSymbol(
      name: "IndigoHIDMessageForMouseNSEvent", kind: .simulatorKitFunction, capability: .hid,
      purpose: "seeds the touch event the helper rewrites into a digitizer message",
      transport: .indigo),
    RuntimeSymbol(
      name: "lookup:error:", kind: .selector(onClass: "SimDevice"), capability: .hid,
      purpose: "finds the guest's dtuhidd HID service", transport: .dtuhid),
    RuntimeSymbol(
      name: "xpc_endpoint_create_mach_port_4sim", kind: .processFunction, capability: .hid,
      purpose: "wraps the guest service port in an XPC endpoint", transport: .dtuhid),
    RuntimeSymbol(
      name: "xpc_connection_enable_sim2host_4sim", kind: .processFunction, capability: .hid,
      purpose: "lets dtuhidd accept payloads from the host", transport: .dtuhid),

    RuntimeSymbol(
      name: "AXPTranslator", kind: .objcClass, capability: .accessibility,
      purpose: "translates the guest accessibility tree to host elements"),
    RuntimeSymbol(
      name: "frontmostApplicationWithDisplayId:bridgeDelegateToken:",
      kind: .selector(onClass: "AXPTranslator"), capability: .accessibility,
      purpose: "resolves the frontmost application's root element"),
    RuntimeSymbol(
      name: "macPlatformElementFromTranslation:", kind: .selector(onClass: "AXPTranslator"),
      capability: .accessibility, purpose: "converts a translation into a readable element"),
    RuntimeSymbol(
      name: "AXPTranslatorResponse", kind: .objcClass, capability: .accessibility,
      purpose: "carries accessibility responses; `empty` unblocks a timed-out read"),
    RuntimeSymbol(
      name: "sendAccessibilityRequestAsync:completionQueue:completionHandler:",
      kind: .selector(onClass: "SimDevice"), capability: .accessibility,
      purpose: "the CoreSimulator transport for accessibility requests"),
  ]

  static func symbols(for capability: HelperCapability) -> [RuntimeSymbol] {
    let transport: HIDTransportKind = SynaraCoreSimulatorUsesDTUHID() ? .dtuhid : .indigo
    return all.filter { $0.capability == capability && ($0.transport ?? transport) == transport }
  }
}

struct MissingSymbol {
  let name: String
  let purpose: String
}

struct CapabilityReport {
  let capability: HelperCapability
  let missing: [MissingSymbol]
  let failure: String?

  var ok: Bool { missing.isEmpty && failure == nil }

  var json: Any {
    if ok { return "ok" }
    var payload: [String: Any] = [:]
    if let first = missing.first {
      payload["missingSymbol"] = first.name
      payload["purpose"] = first.purpose
    }
    if missing.count > 1 {
      payload["missingSymbols"] = missing.map(\.name)
    }
    if let failure {
      payload["error"] = failure
    }
    return payload
  }
}
