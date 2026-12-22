import AppKit
import CoreGraphics
import Foundation
import SwiftUI

// Standalone test for the notch island's placement math and SwiftUI states.
//
// Run from apps/desktop/native/appsnap:
//   xcrun swiftc -O NotchIslandGeometry.swift NotchIslandModel.swift NotchIslandShape.swift \
//     NotchIslandView.swift NotchIslandContent.swift NotchIslandChatView.swift \
//     tests/notch-island/main.swift \
//     -framework AppKit -framework SwiftUI -o /tmp/notch-island-test && /tmp/notch-island-test [png-dir]
//
// With a directory argument it also renders each island state to PNG there,
// which is how the shapes are reviewed without Screen Recording access.

var checks = 0
var failures = 0

func expect<T: Equatable>(_ label: String, _ actual: T, _ expected: T) {
    checks += 1
    if actual != expected {
        failures += 1
        print("FAIL: \(label) — expected \(expected), got \(actual)")
    }
}

// A 16-inch MacBook Pro at its default resolution, as NSScreen reports it.
let builtInNotched = NotchIslandScreenMetrics(
    frame: CGRect(x: 0, y: 0, width: 1728, height: 1117),
    visibleFrame: CGRect(x: 0, y: 0, width: 1728, height: 1085),
    safeAreaTop: 32,
    auxiliaryTopLeftWidth: 771.5,
    auxiliaryTopRightWidth: 771.5,
    isBuiltIn: true,
    statusBarThickness: 24
)
let external = NotchIslandScreenMetrics(
    frame: CGRect(x: 1728, y: 0, width: 2560, height: 1440),
    visibleFrame: CGRect(x: 1728, y: 0, width: 2560, height: 1415),
    safeAreaTop: 0,
    auxiliaryTopLeftWidth: nil,
    auxiliaryTopRightWidth: nil,
    isBuiltIn: false,
    statusBarThickness: 24
)
let autoHidingExternal = NotchIslandScreenMetrics(
    frame: external.frame,
    visibleFrame: external.frame,
    safeAreaTop: 0,
    auxiliaryTopLeftWidth: nil,
    auxiliaryTopRightWidth: nil,
    isBuiltIn: false,
    statusBarThickness: 24
)

// Notch rect
expect(
    "notch rect on the built-in display",
    NotchIslandGeometry.notchRect(for: builtInNotched),
    CGRect(x: 771.5, y: 1085, width: 185, height: 32)
)
expect("no notch on an external display", NotchIslandGeometry.notchRect(for: external), nil)

// Screen choice
let notchedSecond = NotchIslandGeometry.placement(for: [external, builtInNotched])
expect("notched built-in display wins over the menu-bar display", notchedSecond?.kind, .notch)
expect("notched display index", notchedSecond?.screenIndex, 1)

let pill = NotchIslandGeometry.placement(for: [external])
expect("no notch anywhere falls back to a pill", pill?.kind, .pill)
expect("pill sits on the menu-bar display", pill?.screenIndex, 0)
expect("pill height is the reserved menu bar", pill?.notch.height, 25)
expect("pill is centered", pill?.notch.midX, external.frame.midX)
expect("pill touches the top edge", pill?.notch.maxY, external.frame.maxY)
expect(
    "auto-hiding menu bar uses the status bar thickness",
    NotchIslandGeometry.placement(for: [autoHidingExternal])?.notch.height,
    24
)
expect("no screens, no placement", NotchIslandGeometry.placement(for: []), nil)

// Panel
if let notch = notchedSecond {
    let panel = NotchIslandGeometry.panelFrame(for: notch)
    expect("panel top is the screen top", panel.maxY, builtInNotched.frame.maxY)
    expect("panel is centered on the notch", panel.midX, notch.notch.midX)
    expect(
        "panel fits the expanded island",
        panel.width >= NotchIslandGeometry.expandedWidth
            && panel.height >= 32 + NotchIslandGeometry.expandedContentHeight(list: .tallest),
        true
    )
}

expect(
    "each section adds a label",
    NotchIslandGeometry.expandedContentHeight(list: NotchIslandListShape(rows: 3, sections: 2))
        - NotchIslandGeometry.expandedContentHeight(list: NotchIslandListShape(rows: 3, sections: 1)),
    NotchIslandGeometry.sectionLabelHeight
)

// Presence
expect("an idle notch keeps its ears", NotchIslandGeometry.presence(kind: .notch, hasActivity: false, isExpanded: false, isSuppressed: false), .compact)
expect("idle pill hides", NotchIslandGeometry.presence(kind: .pill, hasActivity: false, isExpanded: false, isSuppressed: false), .hidden)
expect("activity shows ears", NotchIslandGeometry.presence(kind: .pill, hasActivity: true, isExpanded: false, isSuppressed: false), .compact)
expect("hover expands", NotchIslandGeometry.presence(kind: .notch, hasActivity: false, isExpanded: true, isSuppressed: false), .expanded)
expect("fullscreen suppression wins", NotchIslandGeometry.presence(kind: .pill, hasActivity: true, isExpanded: true, isSuppressed: true), .hidden)

expect("a docked chat takes the island over", NotchIslandGeometry.presence(kind: .notch, hasActivity: true, isExpanded: false, isSuppressed: false, isChatDocked: true), .chat)
expect("fullscreen hides a docked chat too", NotchIslandGeometry.presence(kind: .notch, hasActivity: true, isExpanded: true, isSuppressed: true, isChatDocked: true), .hidden)

// Chat
let emojiLimit = String(repeating: "🙂", count: 10_000)
expect("a full UTF-16 reply fits", notchIslandCanSend(emojiLimit), true)
expect("an oversized reply stays editable", notchIslandCanSend(emojiLimit + "a"), false)
expect("empty replies stay disabled", notchIslandCanSend(""), false)

var follow = NotchIslandTranscriptFollow()
func layout(_ offset: CGFloat, _ height: CGFloat) -> Bool {
    follow.shouldScroll(content: CGRect(x: 0, y: -offset, width: 300, height: height), viewportHeight: 200)
}
expect("long chat opens at end", layout(0, 500), true)
expect("no extra scroll at end", layout(300, 500), false)
expect("growth at end follows", layout(300, 530), true)
expect("settled growth stops", layout(330, 530), false)
expect("scrolling up releases follow", layout(285, 530), false)
expect("streaming leaves reader alone", layout(285, 580), false)
expect("approval leaves reader alone", follow.viewportChanged(to: 150), false)
expect("resizing can expose the bottom", follow.viewportChanged(to: 295), false)
expect("a resize alone cannot rearm follow", follow.viewportChanged(to: 200), false)
expect("scrolling down partway stays detached", layout(325, 580), false)
expect("scrolling back to end settles", layout(380, 580), false)
expect("composer growing follows", follow.viewportChanged(to: 170), true)
expect("subsequent activity follows", layout(380, 600), true)

// Opening a fold keeps its line in place; closing one at the end resumes follow.
follow.toggled(open: true)
expect("an opened fold does not jump to the end", layout(430, 760), false)
expect("streaming leaves an opened fold alone", layout(430, 790), false)
follow.toggled(open: false)
expect("closing a fold lands on the end", layout(430, 600), false)
expect("a closed fold at the end follows again", layout(430, 640), true)

// In a short chat an opened fold can still leave the end in view, so follow never stops.
var shortFollow = NotchIslandTranscriptFollow()
func shortLayout(_ height: CGFloat) -> Bool {
    shortFollow.shouldScroll(content: CGRect(x: 0, y: 0, width: 300, height: height), viewportHeight: 400)
}
expect("a short chat fits", shortLayout(100), false)
shortFollow.toggled(open: true)
expect("an opened fold still fits", shortLayout(200), false)
expect("output after it follows once it overflows", shortLayout(450), true)

let chatJSON = """
{"threadId":"a","title":"t","working":true,"items":[
 {"id":"g","kind":"group","text":"Ran 3 commands","open":false,"failure":"1 failed","running":"1 running"},
 {"id":"h","kind":"turn","text":"Working for","startedAt":1000,"rule":true}]}
"""
let decodedChat = try? JSONDecoder().decode(NotchIslandChat.self, from: Data(chatJSON.utf8))
expect("a group line decodes with its counts", decodedChat?.items.first?.running, "1 running")
expect("a live header decodes with its start", decodedChat?.items.last?.startedAt, 1000)
let detailJSON = #"{"id":"d","kind":"detail","text":"boom","detail":{"format":"code","header":"Stderr","tone":"error","badge":"Exit code 1"}}"#
let decodedDetail = try? JSONDecoder().decode(NotchIslandChat.Item.self, from: Data(detailJSON.utf8))
expect("a detail decodes with how to draw it", decodedDetail?.detail?.tone, .error)

func elapsed(_ seconds: Double) -> String {
    notchIslandElapsed(since: 0, at: Date(timeIntervalSince1970: seconds))
}
expect(
    "elapsed time reads as the app writes it",
    [elapsed(0), elapsed(59), elapsed(60), elapsed(125), elapsed(3_600), elapsed(3_725), elapsed(90_000), elapsed(86_400)],
    ["0s", "59s", "1m", "2m 5s", "1h", "1h 2m", "1d 1h", "1d"]
)

let chatSize = NotchIslandGeometry.islandSize(for: .chat, notch: CGSize(width: 185, height: 32), list: .tallest)
expect("the chat island has its own size", chatSize, CGSize(width: NotchIslandGeometry.chatWidth, height: 32 + NotchIslandGeometry.chatContentHeight))
if let notch = notchedSecond {
    let panel = NotchIslandGeometry.panelFrame(for: notch)
    expect("panel fits the chat island", panel.width >= chatSize.width && panel.height >= chatSize.height, true)
}
expect(
    "a docked chat keeps its hover zone",
    NotchIslandGeometry.hoverZone(presence: .chat, island: CGRect(x: 0, y: 0, width: 500, height: 472)).isNull,
    false
)

// Sizes and hover zones
let notchSize = CGSize(width: 185, height: 32)
expect("hidden is the notch", NotchIslandGeometry.islandSize(for: .hidden, notch: notchSize, list: .empty), notchSize)
expect(
    "compact adds an ear each side",
    NotchIslandGeometry.islandSize(for: .compact, notch: notchSize, list: .tallest),
    CGSize(width: 185 + NotchIslandGeometry.earWidth * 2, height: 32)
)
expect(
    "open island grows with its rows",
    NotchIslandGeometry.islandSize(for: .expanded, notch: notchSize, list: NotchIslandListShape(rows: 1, sections: 1)).height
        < NotchIslandGeometry.islandSize(for: .expanded, notch: notchSize, list: .tallest).height,
    true
)
expect(
    "rows beyond the cap do not grow it",
    NotchIslandGeometry.expandedContentHeight(list: NotchIslandListShape(rows: 9, sections: 4)),
    NotchIslandGeometry.expandedContentHeight(list: .tallest)
)
expect(
    "hidden has no hover zone",
    NotchIslandGeometry.hoverZone(presence: .hidden, island: CGRect(x: 0, y: 0, width: 10, height: 10)).isNull,
    true
)

// Fullscreen detection
let display = CGRect(x: 0, y: 0, width: 2560, height: 1440)
expect("a window covering the display is fullscreen", NotchIslandGeometry.coversDisplay(windowBounds: display, displayBounds: display), true)
expect(
    "a zoomed window below the menu bar is not",
    NotchIslandGeometry.coversDisplay(windowBounds: CGRect(x: 0, y: 25, width: 2560, height: 1415), displayBounds: display),
    false
)

// Clicking a fold or a call asks the host to toggle it; plain lines and details do nothing.
MainActor.assumeIsolated {
    _ = NSApplication.shared
    let model = NotchIslandModel()
    model.placementKind = .notch
    model.notchSize = notchSize
    model.reduceMotion = true
    model.isExpanded = true
    model.chatThreadId = "a"
    model.chat = NotchIslandChat(
        threadId: "a", title: "Chat", project: nil, provider: nil, state: .working, working: true,
        items: [
            .init(id: "plain", kind: .tool, text: "Ran one command"),
            .init(id: "fold", kind: .group, text: "Ran 4 commands", open: false),
            .init(id: "call", kind: .tool, text: "Ran git status", open: true),
            .init(id: "call:d", kind: .detail, text: "$ git status", detail: .init(format: .code)),
        ],
        approval: nil
    )
    var toggled: [String] = []
    model.onToggleItem = { toggled.append("\($0):\($1)") }
    let size = CGSize(width: 580, height: 520)
    let host = NSHostingView(
        rootView: NotchIslandView(model: model).frame(width: size.width, height: size.height, alignment: .top)
    )
    let window = NSWindow(
        contentRect: CGRect(x: -10_000, y: -10_000, width: size.width, height: size.height),
        styleMask: [.borderless], backing: .buffered, defer: false
    )
    window.contentView = host
    window.orderBack(nil)
    host.layoutSubtreeIfNeeded()
    RunLoop.main.run(until: Date().addingTimeInterval(0.4))
    for y in stride(from: size.height - 100, to: size.height - 260, by: -8) {
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            if let event = NSEvent.mouseEvent(
                with: type, location: CGPoint(x: 120, y: y), modifierFlags: [], timestamp: 0,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
            ) {
                window.sendEvent(event)
            }
        }
        RunLoop.main.run(until: Date().addingTimeInterval(0.02))
    }
    expect("a fold opens and an opened call closes on a click", Set(toggled), ["fold:true", "call:false"])
    window.orderOut(nil)
}

// Rendering
if CommandLine.arguments.count > 1 {
    let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let rows = [
        NotchIslandSnapshot.Row(threadId: "a", title: "Add the notch island", project: "synara", provider: "claudeAgent", state: .approval),
        NotchIslandSnapshot.Row(threadId: "b", title: "Which badge color?", project: "website", provider: "cursor", state: .input),
        NotchIslandSnapshot.Row(threadId: "c", title: "Fix reconnect race in session resume", project: "synara", provider: "codex", state: .working),
        NotchIslandSnapshot.Row(threadId: "d", title: "Release notes for 1.2", project: "website", provider: "claudeAgent", state: .done),
    ]
    func snap(_ lead: NotchIslandSnapshot.Lead, _ count: Int, rows: [NotchIslandSnapshot.Row]) -> NotchIslandSnapshot {
        NotchIslandSnapshot(lead: lead, count: count, needsYou: 2, working: 3, done: 4, failed: 0, rows: rows)
    }
    let cases: [(String, NotchIslandSnapshot, Bool, NotchIslandPlacementKind)] = [
        ("compact-idle", snap(.idle, 0, rows: []), false, .notch),
        ("compact-working", snap(.working, 3, rows: Array(rows.suffix(2))), false, .notch),
        ("compact-needs-you", snap(.needsYou, 2, rows: rows), false, .notch),
        ("compact-pill-done", snap(.finished, 4, rows: Array(rows.suffix(1))), false, .pill),
        ("expanded-rows", snap(.needsYou, 2, rows: rows), true, .notch),
        ("expanded-three-rows", snap(.needsYou, 2, rows: Array(rows.prefix(3))), true, .notch),
        ("expanded-two-rows", snap(.working, 3, rows: Array(rows.suffix(2))), true, .notch),
        ("expanded-empty", .idle, true, .notch),
    ]
    let iconSVG = ##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="32" height="32"><circle cx="12" cy="12" r="9" fill="#D97757"/></svg>"##
    let codexSVG = ##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="32" height="32"><rect x="4" y="4" width="16" height="16" rx="5" fill="none" stroke="#F5F5F5" stroke-width="2"/></svg>"##

    // NOTCH_ICONS: a file with an `icons` command line (the app's real glyphs).
    let realIcons: [String: NSImage]? = ProcessInfo.processInfo.environment["NOTCH_ICONS"].flatMap { path in
        struct Icons: Decodable { let type: String; let icons: [String: String]? }
        let lines = (try? String(contentsOfFile: path, encoding: .utf8))?.split(separator: "\n") ?? []
        for line in lines {
            if let decoded = try? JSONDecoder().decode(Icons.self, from: Data(line.utf8)), decoded.type == "icons", let icons = decoded.icons {
                return icons.compactMapValues { NSImage(data: Data($0.utf8)) }
            }
        }
        return nil
    }

    @MainActor
    func island(_ snapshot: NotchIslandSnapshot, expanded: Bool, kind: NotchIslandPlacementKind) -> some View {
        let model = NotchIslandModel()
        model.snapshot = snapshot
        model.isExpanded = expanded
        model.placementKind = kind
        model.notchSize = kind == .notch ? notchSize : CGSize(width: NotchIslandGeometry.pillBodyWidth, height: 25)
        model.reduceMotion = true
        model.icons = realIcons ?? [
            "claudeAgent": NSImage(data: Data(iconSVG.utf8))!,
            "codex": NSImage(data: Data(codexSVG.utf8))!,
        ]
        return NotchIslandView(model: model)
    }

    @MainActor
    func write<V: View>(_ view: V, _ name: String) {
        let renderer = ImageRenderer(content: view)
        renderer.scale = 2
        guard let image = renderer.nsImage,
              let tiff = image.tiffRepresentation,
              let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
        else {
            failures += 1
            print("FAIL: could not render \(name)")
            return
        }
        try? png.write(to: directory.appendingPathComponent("\(name).png"))
    }

    // The chat holds a scroll view and a text field, which ImageRenderer cannot draw:
    // those states are laid out in an offscreen window and captured from its view.
    @MainActor
    func writeHosted<V: View>(_ view: V, size: CGSize, _ name: String) {
        let host = NSHostingView(rootView: view)
        host.frame = CGRect(origin: .zero, size: size)
        let window = NSWindow(
            contentRect: CGRect(x: -10_000, y: -10_000, width: size.width, height: size.height),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.contentView = host
        window.orderBack(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else {
            failures += 1
            print("FAIL: could not render \(name)")
            return
        }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? bitmap.representation(using: .png, properties: [:])?
            .write(to: directory.appendingPathComponent("\(name).png"))
        window.orderOut(nil)
    }

    let minutesAgo = Date().addingTimeInterval(-134).timeIntervalSince1970 * 1000
    let foldedItems: [NotchIslandChat.Item] = [
        .init(id: "1", kind: .user, text: "Merge #213 once Codex has looked at #209, then run `bun run test`."),
        .init(id: "h", kind: .turn, text: "Working for", startedAt: minutesAgo, rule: true),
        .init(id: "2", kind: .assistant, text: "Billing still blocks CI, so I ran the same workflow steps locally on #209: all pass."),
        .init(id: "g1", kind: .group, text: "Ran 4 commands, read 2 files", icon: "work-mixed", open: false),
        .init(id: "3", kind: .assistant, text: "#209 is clean. I check the state again, merge it and rebase #212 onto `main`."),
        .init(id: "g2", kind: .group, text: "Ran 3 commands", icon: "work-terminal", failure: "1 failed", running: "1 running", open: false),
        .init(id: "working", kind: .working, text: "Running gh pr view 212 --json body --jq .body", icon: "work-terminal", shimmer: true),
    ]
    let openItems: [NotchIslandChat.Item] = [
        .init(id: "t", kind: .turn, text: "Worked for 4m 12s", open: true, rule: true),
        .init(id: "n", kind: .narration, text: "I'll wire the transcript through the helper first, then the composer."),
        .init(id: "g", kind: .group, text: "Edited 2 files, ran 1 command", icon: "work-mixed", failure: "1 failed", open: true),
        .init(id: "g:1", kind: .tool, text: "Edited NotchIslandView.swift", icon: "work-edit", added: 18, removed: 4, nested: true),
        .init(id: "g:2", kind: .tool, text: "Edited NotchIslandModel.swift", icon: "work-edit", added: 6, nested: true),
        .init(id: "g:3", kind: .tool, text: "Ran swiftc -typecheck", icon: "work-terminal", failure: "Failed · exit 1", nested: true),
        .init(id: "m", kind: .more, text: "+5 more tool calls", open: false),
        .init(id: "a", kind: .assistant, text: "The island now grows into a chat; see [the guide](https://example.com)."),
        .init(id: "e", kind: .note, text: "Stopped by you after 12s"),
    ]
    let log = (1 ... 40).map { "PASS  src/components/chat/suite-\($0).test.ts (\($0 * 3) tests)" }.joined(separator: "\n")
    let detailItems: [NotchIslandChat.Item] = [
        .init(id: "g", kind: .group, text: "Ran 2 commands, edited 1 file", icon: "work-mixed", failure: "1 failed", open: true),
        .init(id: "g:1", kind: .tool, text: "Ran git status --short", icon: "work-terminal", open: true, nested: true),
        .init(id: "g:1:d", kind: .detail, text: "$ git status --short\n\n M apps/web/src/index.css\n?? notes.md", nested: true, detail: .init(format: .code, badge: "Exit code 0")),
        .init(id: "g:2", kind: .tool, text: "Edited NotchIslandView.swift", icon: "work-edit", added: 2, removed: 1, open: true, nested: true),
        .init(id: "g:2:d", kind: .detail, text: "--- a/NotchIslandView.swift\n+++ b/NotchIslandView.swift\n@@ -40,3 +40,4 @@\n     static let hover = Color.white\n-    static let branch = line\n+    static let branch = Color.white\n+        .opacity(0.16)", nested: true, detail: .init(format: .diff, title: "Diff")),
        .init(id: "g:3", kind: .tool, text: "Ran bun run test", icon: "work-terminal", failure: "Failed · exit 1", open: false, nested: true),
    ]
    let longItems: [NotchIslandChat.Item] = [
        .init(id: "a", kind: .tool, text: "Ran bun run test", icon: "work-terminal", open: true),
        .init(id: "a:d0", kind: .detail, text: "Status\tRunning a tool\nStarted\t13:02:11\nElapsed\t48s", detail: .init(format: .fields, title: "Activity")),
        .init(id: "a:d1", kind: .detail, text: log, detail: .init(format: .code, header: "Stderr", tone: .error, badge: "Exit code 1", warning: "Truncated")),
        .init(id: "b", kind: .tool, text: "Read package.json", icon: "work-read", open: false),
    ]
    /// The app's own work glyphs, exported from the web build, when present.
    let workIcons: [String: NSImage] = ProcessInfo.processInfo.environment["NOTCH_WORK_ICONS"].map { path in
        var icons: [String: NSImage] = [:]
        let directory = URL(fileURLWithPath: path)
        for file in (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        where file.pathExtension == "svg" {
            if let data = try? Data(contentsOf: file), let image = NSImage(data: data) {
                icons["work-\(file.deletingPathExtension().lastPathComponent)"] = image
            }
        }
        return icons
    } ?? [:]
    @MainActor
    func chatModel(
        approval: Bool,
        working: Bool,
        items: [NotchIslandChat.Item]
    ) -> NotchIslandModel {
        let model = NotchIslandModel()
        model.snapshot = snap(approval ? .needsYou : .working, 2, rows: rows)
        model.placementKind = .notch
        model.notchSize = notchSize
        model.reduceMotion = true
        model.icons = realIcons ?? [
            "claudeAgent": NSImage(data: Data(iconSVG.utf8))!,
            "codex": NSImage(data: Data(codexSVG.utf8))!,
        ]
        model.icons.merge(workIcons) { _, new in new }
        model.chatThreadId = "a"
        model.chat = NotchIslandChat(
            threadId: "a",
            title: "Add the notch island",
            project: "synara",
            provider: "claudeAgent",
            state: approval ? .approval : .working,
            working: working,
            items: items,
            approval: approval
                ? .init(requestId: "r", summary: "Run this command?", detail: "bun run test apps/desktop/src/notchIsland.test.ts")
                : nil
        )
        return model
    }

    MainActor.assumeIsolated {
        _ = NSApplication.shared
        let dockedSize = CGSize(width: 580, height: 520)
        func docked(_ model: NotchIslandModel) -> some View {
            NotchIslandView(model: model)
                .frame(width: dockedSize.width, height: dockedSize.height, alignment: .top)
                .background(Color(white: 0.85))
        }
        writeHosted(docked(chatModel(approval: false, working: true, items: foldedItems)), size: dockedSize, "chat-docked-working")
        writeHosted(docked(chatModel(approval: true, working: true, items: foldedItems)), size: dockedSize, "chat-docked-approval")
        writeHosted(docked(chatModel(approval: false, working: false, items: openItems)), size: dockedSize, "chat-docked-idle")
        writeHosted(docked(chatModel(approval: false, working: false, items: detailItems)), size: dockedSize, "chat-docked-details")
        writeHosted(docked(chatModel(approval: false, working: true, items: longItems)), size: dockedSize, "chat-docked-long-output")
        let loading = chatModel(approval: false, working: false, items: openItems)
        loading.chat = nil
        writeHosted(docked(loading), size: dockedSize, "chat-docked-loading")
        for (name, snapshot, expanded, kind) in cases {
            write(
                island(snapshot, expanded: expanded, kind: kind)
                    .frame(width: 520, height: 380)
                    .background(Color(white: 0.85)),
                name
            )
        }
    }
}

print("\(checks - failures)/\(checks) checks passed")
exit(failures == 0 ? 0 : 1)
