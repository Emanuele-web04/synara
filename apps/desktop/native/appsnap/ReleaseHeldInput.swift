import CoreGraphics
import Foundation

/// A driver killed mid-gesture leaves macOS holding a synthetic button or modifier down; mouse-ups and a flags-clear are idempotent.
func releaseHeldInputEvents() -> [String: Any] {
    let location = CGEvent(source: nil)?.location ?? .zero

    var releases: [CGEvent] = []
    for (mouseType, button) in [
        (CGEventType.leftMouseUp, CGMouseButton.left),
        (CGEventType.rightMouseUp, CGMouseButton.right),
        (CGEventType.otherMouseUp, CGMouseButton.center),
    ] {
        guard let event = CGEvent(
            mouseEventSource: nil,
            mouseType: mouseType,
            mouseCursorPosition: location,
            mouseButton: button
        ) else {
            return [
                "type": "release-held-input",
                "released": false,
                "reason": "mouse_event_create_failed",
            ]
        }
        releases.append(event)
    }

    guard let flagsClear = CGEvent(source: nil) else {
        return [
            "type": "release-held-input",
            "released": false,
            "reason": "flags_event_create_failed",
        ]
    }
    flagsClear.type = .flagsChanged
    flagsClear.flags = []

    for event in releases {
        event.post(tap: .cghidEventTap)
    }
    flagsClear.post(tap: .cghidEventTap)

    return [
        "type": "release-held-input",
        "released": true,
        "details": ["left_mouse_up", "right_mouse_up", "other_mouse_up", "modifier_flags"],
    ]
}
