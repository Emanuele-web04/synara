// FILE: matesStore.ts
// Purpose: The SynMate client store: the live `mates.*` data for the whole window, kept current by
//          the `mates.event` stream (its first event is a snapshot). Not persisted: the server is
//          the source of truth and resends a snapshot on every (re)connect.
// Layer: UI state store
// Exports: useMatesStore, MatesStatus, startMatesLiveSync, useMatesLiveSync,
//          restartMatesLiveSync, ensureMatesMain, retryMatesLoad, errorCodeOf, messageOf

import type { MateStreamEvent } from "@synara/contracts";
import { useEffect } from "react";
import { create } from "zustand";

import { errorCodeOf, startAltoLiveSync } from "../lib/altoLiveSync";
import { MATES_ON } from "../betaFeatures";
import { readNativeApi } from "../nativeApi";
import {
  EMPTY_MATES_DATA,
  applyMateStreamEvent,
  snapshotToData,
  type MatesData,
} from "./matesState.logic";

/**
 * `unavailable`: the connected host has no SynMate.
 * `subscription_required`: Stable host requires an active Synara Alto (Pro) subscription.
 */
export type MatesStatus =
  | "idle"
  | "loading"
  | "ready"
  | "unavailable"
  | "sign_in_required"
  | "subscription_required"
  | "error";

interface MatesStoreState {
  readonly status: MatesStatus;
  readonly data: MatesData;
  readonly error: string | null;
  readonly applyEvent: (event: MateStreamEvent) => void;
  readonly setStatus: (status: MatesStatus, error?: string | null) => void;
}

export const useMatesStore = create<MatesStoreState>()((set) => ({
  status: "idle",
  data: EMPTY_MATES_DATA,
  error: null,
  applyEvent: (event) =>
    set((state) => ({
      data: applyMateStreamEvent(state.data, event),
      status: "ready",
      error: null,
    })),
  setStatus: (status, error = null) => set({ status, error }),
}));

const UNAVAILABLE_PATTERN =
  /FEATURE_UNAVAILABLE|METHOD_NOT_FOUND|SynMate is available in|SynMate is not available/i;
const SUBSCRIPTION_PATTERN = /SUBSCRIPTION_REQUIRED|requires? (?:an active )?Synara Alto/i;

export { errorCodeOf };

/** The error's own message, as SynMate's toasts and states show it. */
export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function statusForError(error: unknown): {
  readonly status: MatesStatus;
  readonly message: string;
} {
  const code = errorCodeOf(error);
  const message = messageOf(error);
  if (code === "BILLING_PENDING") return { status: "loading", message };
  if (code === "SIGN_IN_REQUIRED") return { status: "sign_in_required", message };
  if (code === "SUBSCRIPTION_REQUIRED" || (!code && SUBSCRIPTION_PATTERN.test(message))) {
    return { status: "subscription_required", message };
  }
  if (code === "FEATURE_UNAVAILABLE" || UNAVAILABLE_PATTERN.test(message)) {
    return { status: "unavailable", message };
  }
  return { status: "error", message };
}

function failLoad(error: unknown) {
  const next = statusForError(error);
  if (
    next.status === "subscription_required" ||
    next.status === "sign_in_required" ||
    next.status === "loading" ||
    errorCodeOf(error) === "BILLING_UNAVAILABLE"
  ) {
    // A subsequent check must not show the previous account's chat while loading.
    useMatesStore.setState({ data: EMPTY_MATES_DATA, status: next.status, error: next.message });
    return;
  }
  useMatesStore.getState().setStatus(next.status, next.message);
}

let stopLiveSync: (() => void) | null = null;

/**
 * Listens to the SynMate stream for the lifetime of the window and loads a first snapshot.
 * Safe to call more than once; returns a stop function for tests.
 */
export function startMatesLiveSync(): () => void {
  if (!MATES_ON) return () => undefined;
  if (stopLiveSync) return stopLiveSync;
  const api = readNativeApi();
  if (!api) return () => undefined;
  const store = useMatesStore.getState();
  if (store.status === "idle") store.setStatus("loading");
  const stop = startAltoLiveSync({
    subscribe: api.mates.onEvent,
    list: () => api.mates.list(),
    applyEvent: (event) => useMatesStore.getState().applyEvent(event),
    applySnapshot: (snapshot) =>
      useMatesStore.setState({ data: snapshotToData(snapshot), status: "ready", error: null }),
    fail: failLoad,
  });
  stopLiveSync = () => {
    stop();
    ensuringMain = null;
    stopLiveSync = null;
  };
  return stopLiveSync;
}

/** Starts the live sync when the component mounts: mates are followed across the app, not only on
 * the Mates page. */
export function useMatesLiveSync(): void {
  useEffect(() => {
    startMatesLiveSync();
  }, []);
}

/** Re-subscribes and reloads SynMate after account sign-in or Alto plan activation. */
export function restartMatesLiveSync(): () => void {
  stopLiveSync?.();
  useMatesStore.getState().setStatus("idle", null);
  return startMatesLiveSync();
}

let ensuringMain: Promise<void> | null = null;

/** Creates the main SynMate on first visit (idempotent on the server). */
export function ensureMatesMain(): Promise<void> {
  if (!MATES_ON) return Promise.resolve();
  const api = readNativeApi();
  if (!api) return Promise.resolve();
  const current = useMatesStore.getState();
  if (current.status !== "ready" || current.data.mates.some((mate) => mate.kind === "main")) {
    return Promise.resolve();
  }
  if (ensuringMain) return ensuringMain;
  const request = api.mates
    .ensureMain({})
    .then((mate) => {
      if (request === ensuringMain && useMatesStore.getState().status === "ready")
        useMatesStore.getState().applyEvent({ type: "mate-upserted", mate });
    })
    .catch((error: unknown) => {
      if (request !== ensuringMain || useMatesStore.getState() !== current) return;
      if (
        errorCodeOf(error) === "BILLING_PENDING" ||
        errorCodeOf(error) === "BILLING_UNAVAILABLE"
      ) {
        restartMatesLiveSync();
        return;
      }
      failLoad(error);
    })
    .finally(() => {
      if (ensuringMain === request) ensuringMain = null;
    });
  ensuringMain = request;
  return request;
}

/** Reloads SynMate after a failed load. */
export function retryMatesLoad(): void {
  restartMatesLiveSync();
}
