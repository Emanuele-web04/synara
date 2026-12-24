import CoreGraphics
import Foundation

// Run from apps/desktop/native/appsnap:
//   cat PointTarget.swift tests/point-target/main.swift > /tmp/point-target.swift && xcrun swift /tmp/point-target.swift

var checks = 0
var failures = 0

func expect<T: Equatable>(_ label: String, _ actual: T, _ expected: T) {
    checks += 1
    if actual != expected {
        failures += 1
        print("FAIL: \(label): expected \(expected), got \(actual)")
    }
}

let window = CGRect(x: 0, y: 0, width: 1_000, height: 800)
let pointer = CGPoint(x: 120, y: 210)

// A message: a word, in a line of the same size, in the message, in the pane, in the page.
let message = [
    PointNode(role: "AXStaticText", frame: CGRect(x: 100, y: 200, width: 200, height: 20)),
    PointNode(role: "AXGroup", frame: CGRect(x: 60, y: 160, width: 700, height: 90)),
    PointNode(role: "AXGroup", frame: CGRect(x: 60, y: 160, width: 700, height: 90)),
    PointNode(role: "AXList", frame: CGRect(x: 50, y: 50, width: 720, height: 500)),
    PointNode(role: "AXWebArea", frame: CGRect(x: 0, y: 0, width: 1_000, height: 790)),
]
let levels = PointTarget.levels(message, at: pointer, in: window)
expect("equal frames are one level and the page is not one", levels, [0, 2, 3])
expect("the message is outlined first, not its words", PointTarget.firstLevel(levels, of: message), 1)
expect("a bare word is outlined when nothing else fits", PointTarget.firstLevel([0], of: message), 0)
expect(
    "an element the pointer is not on is no level",
    PointTarget.levels([PointNode(role: "AXButton", frame: CGRect(x: 500, y: 500, width: 40, height: 20))], at: pointer, in: window),
    [])

let slack = "https://app.slack.com/client/T1/C2"
expect(
    "a Slack message is named by its own link, not its author or what it quotes",
    PointTarget.ownLink(
        among: [
            "https://acme.slack.com/team/U123", "https://github.com/acme/app/pull/412",
            "https://acme.slack.com/archives/C2/p1797282110490159",
        ], page: slack),
    "https://acme.slack.com/archives/C2/p1797282110490159")
expect(
    "a pull request row is named by its link",
    PointTarget.ownLink(among: ["https://github.com/acme/app/pull/398"], page: "https://github.com/acme/app/pulls"),
    "https://github.com/acme/app/pull/398")
expect(
    "a link to another site is only a mention",
    PointTarget.ownLink(among: ["https://example.com/a/b"], page: "https://github.com/acme/app"), nil)
expect(
    "two companies under co.uk are two sites",
    PointTarget.ownLink(among: ["https://b.co.uk/x/y"], page: "https://a.co.uk/z"), nil)
expect("sign-in details are dropped", PointTarget.address("https://me:secret@example.com/a"), "https://example.com/a")
expect("a script is not an address", PointTarget.address("javascript:alert(1)"), nil)
expect("an endless address is dropped", PointTarget.address("https://a.b/" + String(repeating: "x", count: 3_000)), nil)

print("\(checks - failures)/\(checks) passed")
exit(failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE)
