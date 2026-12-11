// FILE: watchGate.ts
// Purpose: The heartbeat watch gate's pure rules (HoloBot's script-gated watches, with built-in
//          checks instead of scripts): which definitions may carry a gate, the value each gate
//          kind records, whether a tick wakes the model (only when the value changed, at most
//          AUTOMATION_WATCH_GATE_WAKES_PER_DAY times a local day), and the line the woken run
//          reads about what changed.
// Layer: Pure domain logic (no I/O); the probes live in watchGateProbes.ts.
// Exports: watchGateConfigError, prChecksGateValue, branchHeadGateValue, urlGateValue,
//          decideWatchGate, describeWatchGate, describeWatchGateChange, watchGateWakeNote,
//          localDayKey, WatchGateObservation

import {
  AUTOMATION_WATCH_GATE_WAKES_PER_DAY,
  type AutomationDefinition,
  type AutomationRun,
  type AutomationWatchGate,
  type AutomationWatchGateState,
  type AutomationWatchGateValue,
  type PullRequestDetail,
} from "@synara/contracts";

import { summarizeChecks } from "../mates/mergeProof.ts";

/** One check of a gate: the value it saw, or why it could not see one. */
export type WatchGateObservation =
  | { readonly ok: true; readonly value: AutomationWatchGateValue }
  | { readonly ok: false; readonly error: string };

const GATED_SCHEDULE_TYPES = new Set<AutomationDefinition["schedule"]["type"]>([
  "interval",
  "daily",
  "weekdays",
  "weekly",
  "cron",
]);

/** Why a definition may not carry this gate; null when it may. */
export function watchGateConfigError(input: {
  readonly mode: AutomationDefinition["mode"];
  readonly schedule: AutomationDefinition["schedule"];
  readonly watchGate?: AutomationWatchGate | null | undefined;
}): string | null {
  const gate = input.watchGate;
  if (!gate) return null;
  if (input.mode !== "heartbeat") return "A watch gate needs a heartbeat automation.";
  if (!GATED_SCHEDULE_TYPES.has(input.schedule.type)) {
    return "A watch gate needs a repeating schedule: its first check only records a baseline.";
  }
  if (gate.type === "url") {
    let url: URL;
    try {
      url = new URL(gate.url);
    } catch {
      return "The watch gate URL is not a valid URL.";
    }
    if (url.protocol !== "https:") return "The watch gate URL must use https.";
    if (url.username || url.password) return "The watch gate URL cannot carry credentials.";
  }
  return null;
}

const clipValue = (text: string, max = 200) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

/** A PR's state, its checks in one word (with the failing names) and its merge state. */
export function prChecksGateValue(detail: PullRequestDetail): AutomationWatchGateValue {
  const checks = summarizeChecks(detail.checks);
  const merge =
    detail.state !== "open"
      ? "n/a"
      : (detail.mergeStateStatus?.toLowerCase() ?? detail.mergeability ?? "unknown");
  return {
    pr: detail.isDraft && detail.state === "open" ? "draft" : detail.state,
    checks:
      checks.state === "failing" && checks.failing.length > 0
        ? clipValue(`failing (${checks.failing.toSorted().join(", ")})`)
        : checks.state,
    merge,
  };
}

export function branchHeadGateValue(sha: string): AutomationWatchGateValue {
  return { head: sha.slice(0, 12) };
}

export function urlGateValue(status: number, bodyHash: string): AutomationWatchGateValue {
  return { status: String(status), body: bodyHash.slice(0, 16) };
}

function sameValue(a: AutomationWatchGateValue, b: AutomationWatchGateValue): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return aKeys.length === bKeys.length && aKeys.every((key) => a[key] === b[key]);
}

const pad = (value: number) => String(value).padStart(2, "0");

/** The local calendar day ("YYYY-MM-DD") a wake counts against. */
export function localDayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * One tick's verdict. The first good value is the baseline and never wakes. Later, a value that
 * differs from the recorded one wakes the model and becomes the recorded value; once the day's
 * wakes are spent, the change is noted but the recorded value stays what the model last saw,
 * so the next day's wake still reports the whole change. A failed check never wakes.
 */
export function decideWatchGate(input: {
  readonly state: AutomationWatchGateState | null | undefined;
  readonly observation: WatchGateObservation;
  readonly now: string;
  readonly wakesPerDay?: number;
}): { readonly wake: boolean; readonly state: AutomationWatchGateState } {
  const previous = input.state ?? null;
  const wakesPerDay = input.wakesPerDay ?? AUTOMATION_WATCH_GATE_WAKES_PER_DAY;
  const day = localDayKey(input.now);
  const wakesToday = previous?.wakeDay === day ? previous.wakesOnDay : 0;
  const base: AutomationWatchGateState = {
    value: previous?.value ?? null,
    checkedAt: input.now,
    lastChange: previous?.lastChange ?? null,
    wakeDay: day,
    wakesOnDay: wakesToday,
    consecutiveErrors: 0,
    lastError: null,
  };
  const observation = input.observation;
  if (!observation.ok) {
    return {
      wake: false,
      state: {
        ...base,
        consecutiveErrors: (previous?.consecutiveErrors ?? 0) + 1,
        lastError: clipValue(observation.error, 500),
      },
    };
  }
  const recorded = previous?.value ?? null;
  if (recorded === null) {
    return { wake: false, state: { ...base, value: observation.value } };
  }
  if (sameValue(recorded, observation.value)) {
    return { wake: false, state: base };
  }
  const change = { from: recorded, to: observation.value, at: input.now };
  if (wakesToday >= wakesPerDay) {
    return { wake: false, state: { ...base, lastChange: { ...change, woke: false } } };
  }
  return {
    wake: true,
    state: {
      ...base,
      value: observation.value,
      lastChange: { ...change, woke: true },
      wakesOnDay: wakesToday + 1,
    },
  };
}

export function describeWatchGate(gate: AutomationWatchGate): string {
  switch (gate.type) {
    case "pr-checks":
      return `PR ${gate.repository}#${gate.number}`;
    case "branch-head":
      return `branch ${gate.remote ? `${gate.remote}/` : ""}${gate.branch}`;
    case "url":
      return gate.url;
  }
}

/** "checks: pending → failing (lint); merge: clean" — changed fields first, then the rest. */
export function describeWatchGateChange(
  from: AutomationWatchGateValue,
  to: AutomationWatchGateValue,
): string {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])];
  const changed = keys
    .filter((key) => from[key] !== to[key])
    .map((key) => `${key}: ${from[key] ?? "none"} → ${to[key] ?? "none"}`);
  const unchanged = keys.filter((key) => from[key] === to[key]).map((key) => `${key}: ${to[key]}`);
  return [...changed, ...unchanged].join("; ");
}

/**
 * The line a gated run reads: Synara woke it because the gate changed. Only for the scheduled
 * run the change woke; a manual run or one from before the change gets none.
 */
export function watchGateWakeNote(
  definition: Pick<AutomationDefinition, "watchGate" | "watchGateState">,
  run: Pick<AutomationRun, "trigger" | "scheduledFor">,
): string | null {
  const gate = definition.watchGate;
  const change = definition.watchGateState?.lastChange;
  if (!gate || !change?.woke || run.trigger.type !== "scheduled") return null;
  if (Date.parse(change.at) < Date.parse(run.scheduledFor)) return null;
  return `Watch gate: Synara checked ${describeWatchGate(gate)} and woke you because it changed at ${change.at}: ${describeWatchGateChange(change.from, change.to)}. Synara records the new value; you do not need to.`;
}
