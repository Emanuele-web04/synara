import { describe, expect, it, vi } from "vitest";

import {
  resetAllStreamRetries,
  resetStreamRetryKey,
  STREAM_RETRY_FIELDS,
  streamRetryResetFields,
  type StreamRetryField,
  type StreamRetryReset,
} from "./wsTransportStreamRetries";

const COUNTERS = [
  "capacity",
  "duplicate",
  "threadBootstrap",
  "resnapshot",
  "projectFileWatch",
  "overflow",
  "completion",
] as const;
const TIMERS = ["admissionTimer", "completionTimer"] as const;

function makeMaps(): Record<StreamRetryField, Map<string, number>> {
  return Object.fromEntries(STREAM_RETRY_FIELDS.map((field) => [field, new Map()])) as Record<
    StreamRetryField,
    Map<string, number>
  >;
}

/** Populates every field for `key`; timer ids are unique per key and field. */
function populate(maps: Record<StreamRetryField, Map<string, number>>, key: string, base: number) {
  STREAM_RETRY_FIELDS.forEach((field, index) => maps[field].set(key, base + index));
}

function fieldsPresent(maps: Record<StreamRetryField, Map<string, number>>, key: string) {
  return STREAM_RETRY_FIELDS.filter((field) => maps[field].has(key));
}

const EXPECTED_CLEARED: Record<StreamRetryReset, readonly StreamRetryField[]> = {
  admission: [
    "capacity",
    "duplicate",
    "threadBootstrap",
    "resnapshot",
    "projectFileWatch",
    "overflow",
    "admissionTimer",
  ],
  completion: ["completion", "completionTimer"],
  streamStart: ["admissionTimer", "completionTimer"],
  streamEvent: ["capacity", "duplicate", "threadBootstrap", "resnapshot"],
  streamFailure: ["completion"],
  stop: [...COUNTERS, ...TIMERS],
  stopKeepingAdmission: ["completion", "admissionTimer", "completionTimer"],
};

const RESETS = Object.keys(EXPECTED_CLEARED) as StreamRetryReset[];

describe("wsTransportStreamRetries", () => {
  it("lists every counter and timer field once", () => {
    expect([...STREAM_RETRY_FIELDS].toSorted()).toEqual([...COUNTERS, ...TIMERS].toSorted());
  });

  it.each(RESETS)("decides the %s reset's fields", (reset) => {
    expect([...streamRetryResetFields(reset)].toSorted()).toEqual(
      [...EXPECTED_CLEARED[reset]].toSorted(),
    );
  });

  describe("resetStreamRetryKey", () => {
    it.each(RESETS)(
      "%s clears exactly its fields for one key and cancels their timers",
      (reset) => {
        const maps = makeMaps();
        populate(maps, "a", 100);
        populate(maps, "b", 200);
        const clearTimer = vi.fn();

        resetStreamRetryKey((field) => maps[field], "a", reset, clearTimer);

        const cleared = EXPECTED_CLEARED[reset];
        expect(fieldsPresent(maps, "a")).toEqual(
          STREAM_RETRY_FIELDS.filter((field) => !cleared.includes(field)),
        );
        expect(fieldsPresent(maps, "b")).toEqual(STREAM_RETRY_FIELDS);
        const expectedTimerIds = TIMERS.filter((timer) => cleared.includes(timer)).map(
          (timer) => 100 + STREAM_RETRY_FIELDS.indexOf(timer),
        );
        expect(clearTimer.mock.calls.map(([id]) => id).toSorted()).toEqual(
          expectedTimerIds.toSorted(),
        );
      },
    );

    it("keeps absent fields absent and leaves untouched zero counters present", () => {
      const maps = makeMaps();
      maps.overflow.set("a", 0);
      maps.completion.set("a", 0);
      const clearTimer = vi.fn();

      resetStreamRetryKey((field) => maps[field], "a", "streamEvent", clearTimer);

      expect(fieldsPresent(maps, "a")).toEqual(["overflow", "completion"]);
      expect(maps.capacity.has("a")).toBe(false);
      expect(clearTimer).not.toHaveBeenCalled();
    });

    it("does not cancel anything for a key without timers", () => {
      const maps = makeMaps();
      maps.capacity.set("a", 2);
      const clearTimer = vi.fn();

      resetStreamRetryKey((field) => maps[field], "a", "stop", clearTimer);

      expect(fieldsPresent(maps, "a")).toEqual([]);
      expect(clearTimer).not.toHaveBeenCalled();
    });
  });

  describe("resetAllStreamRetries", () => {
    it.each(["admission", "completion"] as const)(
      "%s clears its fields for every key and cancels every one of their timers",
      (reset) => {
        const maps = makeMaps();
        populate(maps, "a", 100);
        populate(maps, "b", 200);
        const clearTimer = vi.fn();

        resetAllStreamRetries((field) => maps[field], reset, clearTimer);

        const cleared = EXPECTED_CLEARED[reset];
        for (const field of STREAM_RETRY_FIELDS) {
          expect(maps[field].size, field).toBe(cleared.includes(field) ? 0 : 2);
        }
        const expectedTimerIds = TIMERS.filter((timer) => cleared.includes(timer)).flatMap(
          (timer) => [100, 200].map((base) => base + STREAM_RETRY_FIELDS.indexOf(timer)),
        );
        expect(clearTimer.mock.calls.map(([id]) => id).toSorted()).toEqual(
          expectedTimerIds.toSorted(),
        );
      },
    );
  });
});
