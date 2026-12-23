import CoreGraphics

let escapeKeyCode = CGKeyCode(0x35)

/// Caps Lock and secondary-Fn state do not change which physical key was pressed, so they do not disqualify an Escape.
let escapeDisqualifyingFlags: CGEventFlags = [
    .maskCommand,
    .maskAlternate,
    .maskControl,
    .maskShift,
]

/// Hardware events have source pid 0, HID state 1 and no user data; any process-posted event fails at least one of these fields.
enum EscapePhysicalClassifier {
    static func isPhysicalInput(
        type: CGEventType,
        sourceProcessID: Int64,
        sourceStateID: Int64,
        sourceUserData: Int64,
        armed: Bool
    ) -> Bool {
        armed && [.keyDown, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel].contains(type)
            && sourceProcessID == 0
            && sourceStateID == Int64(CGEventSourceStateID.hidSystemState.rawValue)
            && sourceUserData == 0
    }

    static func isPhysicalEscape(
        type: CGEventType,
        keyCode: CGKeyCode,
        flags: CGEventFlags,
        sourceProcessID: Int64,
        sourceStateID: Int64,
        sourceUserData: Int64,
        armed: Bool
    ) -> Bool {
        guard isPhysicalInput(
                  type: type,
                  sourceProcessID: sourceProcessID,
                  sourceStateID: sourceStateID,
                  sourceUserData: sourceUserData,
                  armed: armed
              ),
              type == .keyDown,
              keyCode == escapeKeyCode,
              flags.intersection(escapeDisqualifyingFlags).isEmpty
        else {
            return false
        }
        return true
    }
}
