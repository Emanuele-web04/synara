import type { BotDelegationState } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { BotThreadRow } from "~/synbot/botThread.logic";
import type { WorkLogSynbotNotice } from "~/workLog";

import {
  groupHandoffs,
  handoffMarkOf,
  handoffNeedsYou,
  type HandoffMark,
  type ThreadSegment,
} from "./handoffGroups";

interface Item {
  readonly key: string;
  readonly mark: HandoffMark | null;
}

const line = (key: string, botId: string | null, needsYou = false): Item => ({
  key,
  mark: { botId, needsYou },
});
const other = (key: string): Item => ({ key, mark: null });

const shape = (segments: ThreadSegment<Item>[]) =>
  segments.map((segment) =>
    segment.kind === "row"
      ? segment.item.key
      : { group: segment.items.map((item) => item.key), bots: segment.botIds },
  );

const group = (items: readonly Item[], breaksBefore?: (key: string) => boolean) =>
  shape(groupHandoffs(items, (item) => item.mark, breaksBefore));

describe("groupHandoffs", () => {
  it("folds a run of hand-off lines into one group with each other bot once", () => {
    expect(
      group([other("m1"), line("h1", "qa"), line("h2", "fe"), line("h3", "qa"), other("m2")]),
    ).toEqual(["m1", { group: ["h1", "h2", "h3"], bots: ["qa", "fe"] }, "m2"]);
  });

  it("keeps a single hand-off as its own line", () => {
    expect(group([other("m1"), line("h1", "qa"), other("m2"), line("h2", "fe")])).toEqual([
      "m1",
      "h1",
      "m2",
      "h2",
    ]);
  });

  it("never folds a line that needs the user, and it splits the run", () => {
    expect(
      group([line("h1", "qa"), line("h2", "qa"), line("wait", "fe", true), line("h3", "fe")]),
    ).toEqual([{ group: ["h1", "h2"], bots: ["qa"] }, "wait", "h3"]);
  });

  it("starts a new run where the thread breaks it (the New divider)", () => {
    expect(
      group(
        [line("h1", "qa"), line("h2", "qa"), line("h3", "fe"), line("h4", "fe")],
        (key) => key === "h3",
      ),
    ).toEqual([
      { group: ["h1", "h2"], bots: ["qa"] },
      { group: ["h3", "h4"], bots: ["fe"] },
    ]);
  });

  it("counts a removed bot once and keys the group by its first line", () => {
    const segments = groupHandoffs(
      [line("h1", null), line("h2", null), line("h3", "qa")],
      (item) => item.mark,
    );
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ kind: "group", key: "handoffs:h1", botIds: [null, "qa"] });
  });
});

describe("handoffNeedsYou", () => {
  it("is true while its Start is open or the delegation waits for the user", () => {
    expect(handoffNeedsYou({ state: null, startOpen: true })).toBe(true);
    expect(handoffNeedsYou({ state: "awaiting-start", startOpen: false })).toBe(true);
    expect(handoffNeedsYou({ state: "waiting", startOpen: false })).toBe(true);
    expect(handoffNeedsYou({ state: "working", startOpen: false })).toBe(false);
    expect(handoffNeedsYou({ state: "completed", startOpen: false })).toBe(false);
    expect(handoffNeedsYou({ state: null, startOpen: false })).toBe(false);
  });
});

const from = (delegationId: string): BotThreadRow => ({
  kind: "from",
  key: `from:${delegationId}`,
  delegationId,
  brief: null,
  at: "2026-12-06T10:00:00.000Z",
});
const card = (notice: WorkLogSynbotNotice): BotThreadRow => ({
  kind: "card",
  key: "card:x",
  entryId: "x",
  notice,
});

describe("handoffMarkOf", () => {
  const delegations: Record<string, { state: BotDelegationState }> = {
    d1: { state: "completed" },
    d2: { state: "waiting" },
  };
  const context = {
    delegationOf: (id: string) =>
      delegations[id] ? { ...delegations[id]!, fromBotId: "synbot", toBotId: "qa" } : null,
    startOf: (id: string) => (id === "d3" ? { resolution: null } : null),
    startCardOf: (notice: WorkLogSynbotNotice) =>
      notice.kind === "synbot.card" ? { delegationId: "d1" } : null,
  };
  it("reads a Message from line: the asking bot, and whether it waits for the user", () => {
    expect(handoffMarkOf(from("d1"), context)).toEqual({ botId: "synbot", needsYou: false });
    expect(handoffMarkOf(from("d2"), context)).toEqual({ botId: "synbot", needsYou: true });
    // Gone from the snapshot, its Start still open.
    expect(handoffMarkOf(from("d3"), context)).toEqual({ botId: null, needsYou: true });
  });

  it("reads a Messaged line from its notice, and a lone Start card by its resolution", () => {
    const sent = { kind: "synbot.delegation", payload: { delegationId: "d9", toBotId: "fe" } };
    expect(handoffMarkOf(card(sent as WorkLogSynbotNotice), context)).toEqual({
      botId: "fe",
      needsYou: false,
    });
    const open = { kind: "synbot.card", payload: {} } as WorkLogSynbotNotice;
    expect(handoffMarkOf(card(open), context)).toEqual({ botId: "synbot", needsYou: true });
    const answered = { ...open, resolution: { label: "Start" } } as WorkLogSynbotNotice;
    expect(handoffMarkOf(card(answered), context)).toEqual({ botId: "synbot", needsYou: false });
  });

  it("is null for rows that are not hand-off lines", () => {
    const report = { kind: "synbot.report", payload: null } as WorkLogSynbotNotice;
    expect(handoffMarkOf(card(report), context)).toBeNull();
    expect(handoffMarkOf({ kind: "rule", key: "rule:1", command: "ls" }, context)).toBeNull();
  });
});
