import AppKit
import ApplicationServices

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> AXUIElement {
    var value: CFTypeRef?
    let status = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    guard status == .success, let value, CFGetTypeID(value) == AXUIElementGetTypeID() else {
        fail("missing \(name) (AX error \(status.rawValue))")
    }
    return value as! AXUIElement
}

func now() -> Double { Date().timeIntervalSince1970 * 1000 }

let args = CommandLine.arguments
guard args.count == 3, let pid = pid_t(args[1]), pid > 0,
      let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else {
    fail("benchmark process unavailable")
}

if args[2] == "reopen" {
    let event = NSAppleEventDescriptor(
        eventClass: AEEventClass(kCoreEventClass),
        eventID: AEEventID(kAEReopenApplication),
        targetDescriptor: NSAppleEventDescriptor(processIdentifier: pid),
        returnID: AEReturnID(kAutoGenerateReturnID),
        transactionID: AETransactionID(kAnyTransactionID))
    let start = now()
    do {
        try event.sendEvent(options: .noReply, timeout: 2)
    } catch {
        fail("could not reopen benchmark window: \(error.localizedDescription)")
    }
    print(start)
    exit(0)
}

guard AXIsProcessTrusted() else { fail("macOS Accessibility permission is required") }
guard app.isActive else { fail("benchmark app is not frontmost") }
switch args[2] {
case "close":
    // Command-W closes a chat tab. Exercise the window's actual close button.
    let window = attribute(AXUIElementCreateApplication(pid), kAXMainWindowAttribute)
    let close = attribute(window, kAXCloseButtonAttribute)
    let start = now()
    let status = AXUIElementPerformAction(close, kAXPressAction as CFString)
    guard status == .success else { fail("failed to close window (AX error \(status.rawValue))") }
    print(start)
case "quit":
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 12, keyDown: true),
          let up = CGEvent(keyboardEventSource: nil, virtualKey: 12, keyDown: false) else {
        fail("could not create quit shortcut")
    }
    down.flags = .maskCommand
    up.flags = .maskCommand
    let start = now()
    down.postToPid(pid)
    up.postToPid(pid)
    print(start)
default:
    fail("unsupported window action")
}
