import { expect, it } from "vitest";
import { observedNativeToolCalls, type NativeArmTrace } from "./native-pair-types.ts";

type Event = NativeArmTrace["events"][number];
const start = (ms: number, tool = "computer_get_state"): Event => ({
  ms,
  tool,
  kind: "tool.started",
});
const end = (
  ms: number,
  status: string | undefined = "completed",
  tool = "computer_get_state",
): Event => ({
  ms,
  tool,
  kind: "tool.completed",
  status,
});
const scenario = (events: Event[], overrides: Partial<NativeArmTrace> = {}): NativeArmTrace => ({
  terminal: "completed",
  turns: 1,
  providerWallMs: 99,
  dispatchToTerminalObservationMs: null,
  inputTokens: null,
  cachedInputTokens: null,
  outputTokens: null,
  approvalRequestsObserved: null,
  issues: [],
  events: [{ ms: 0, kind: "turn.started" }, ...events, { ms: 99, kind: "turn.completed" }],
  ...overrides,
});

it.each<{
  name: string;
  events: Event[];
  arm?: "codex" | "synara";
  overrides?: Partial<NativeArmTrace>;
  counts: [number | null, number | null, number | null];
}>([
  { name: "one confirmed call", events: [start(1), end(2)], counts: [0, 0, 0] },
  { name: "one instantaneous failure", events: [start(1), end(1, "failed")], counts: [1, 0, 0] },
  {
    name: "two failures can precede one later start",
    events: [start(1), start(2), end(3, "failed"), end(4, "failed"), start(5), end(6)],
    counts: [2, 2, null],
  },
  {
    name: "a different tool follows",
    events: [
      start(1),
      end(2, "failed"),
      start(3, "computer_click"),
      end(4, "completed", "computer_click"),
    ],
    counts: [1, 0, null],
  },
  {
    name: "same-tool start tied with failure",
    events: [start(1), end(2, "failed"), start(2), end(3)],
    counts: [1, null, null],
  },
  {
    name: "strictly later start resolves earlier tie",
    events: [start(1), end(2, "failed"), start(2), end(3), start(4), end(5)],
    counts: [1, 1, null],
  },
  {
    name: "declined is a recognized outcome",
    events: [start(1), end(2, "declined")],
    counts: [0, 0, 0],
  },
  {
    name: "installed arm",
    arm: "codex",
    events: [start(1, "cua_repl.js"), end(2, "completed", "cua_repl.js")],
    counts: [0, 0, 0],
  },
  {
    name: "globally balanced names mismatch",
    events: [start(1), end(2, "failed", "computer_click")],
    counts: [null, null, null],
  },
  {
    name: "completion precedes start",
    events: [end(1, "failed"), start(2)],
    counts: [null, null, null],
  },
  {
    name: "unmatched repeated completion",
    events: [start(1), end(2), end(3), start(4)],
    counts: [null, null, null],
  },
  {
    name: "missing status",
    events: [start(1), { ms: 2, kind: "tool.completed", tool: "computer_get_state" }],
    counts: [null, null, null],
  },
  { name: "unknown status", events: [start(1), end(2, "unknown")], counts: [null, null, null] },
  {
    name: "missing tool name",
    events: [start(1), { ms: 2, kind: "tool.completed", status: "completed" }],
    counts: [null, null, null],
  },
  {
    name: "collapsed name",
    events: [start(1, "other_tool"), end(2, "failed", "other_tool")],
    counts: [null, null, null],
  },
  {
    name: "unknown computer name",
    events: [start(1, "computer_unknown"), end(2, "completed", "computer_unknown")],
    counts: [null, null, null],
  },
  { name: "foreign arm", arm: "codex", events: [start(1), end(2)], counts: [null, null, null] },
  {
    name: "browser instead of native",
    events: [start(1, "computer_browser_click"), end(2, "completed", "computer_browser_click")],
    counts: [null, null, null],
  },
  {
    name: "nonfinite timestamp",
    events: [start(1), end(NaN, "failed")],
    counts: [null, null, null],
  },
  {
    name: "unproven turn",
    events: [start(1), end(2)],
    overrides: { turns: null },
    counts: [null, null, null],
  },
  {
    name: "incident",
    events: [start(1), end(2)],
    overrides: { issues: ["runtime-retention-gap"] },
    counts: [null, null, null],
  },
  { name: "empty lifecycle", events: [], counts: [null, null, null] },
])("$name", ({ events, arm, overrides, counts: [failed, followed, repeated] }) => {
  expect(observedNativeToolCalls(scenario(events, overrides), arm ?? "synara")).toEqual({
    onlyExpectedToolFamilyObserved: failed !== null,
    failedOuterCallsObserved: failed,
    failedCallsWithLaterSameToolStart: followed,
    repeatedOuterCallsObserved: repeated,
    internalRetries: null,
  });
});
