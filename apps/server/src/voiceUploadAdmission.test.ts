// FILE: voiceUploadAdmission.test.ts
// Purpose: Verifies bounded, leak-free admission for buffered voice uploads.

import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@synara/contracts";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";

import {
  VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE,
  VoiceUploadAdmissionGate,
  resolveVoiceUploadProviderInstance,
} from "./voiceUploadAdmission";

it("keeps voice uploads on native and named profiles without launching for a managed route", async () => {
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      codex_work: { driver: "codex" },
      "managed-codex-1": {
        driver: "codex",
        managedAccount: { ordinal: 1, createdAt: "2026-01-01T00:00:00.000Z", hidden: false },
      },
    },
  };
  const launch = vi.fn();
  const resolve = (providerInstanceId?: string) =>
    Effect.runPromise(
      resolveVoiceUploadProviderInstance(settings, { provider: "codex", providerInstanceId }).pipe(
        Effect.tap(({ instanceId }) => Effect.sync(() => launch(instanceId))),
      ),
    );

  await expect(resolve()).resolves.toMatchObject({ instanceId: "codex" });
  await expect(resolve("codex_work")).resolves.toMatchObject({ instanceId: "codex_work" });
  await expect(resolve("managed-codex-1")).rejects.toThrow(
    "Voice transcription is unavailable for managed provider accounts.",
  );
  expect(launch.mock.calls).toEqual([["codex"], ["codex_work"]]);
});

describe("VoiceUploadAdmissionGate", () => {
  it("rejects excess uploads until an active lease is released", () => {
    const gate = new VoiceUploadAdmissionGate(2);
    const releaseFirst = gate.tryAcquire();
    const releaseSecond = gate.tryAcquire();

    expect(releaseFirst).toBeTypeOf("function");
    expect(releaseSecond).toBeTypeOf("function");
    expect(gate.tryAcquire()).toBeNull();

    releaseFirst?.();
    expect(gate.tryAcquire()).toBeTypeOf("function");
  });

  it("makes lease release idempotent", () => {
    const gate = new VoiceUploadAdmissionGate(1);
    const release = gate.tryAcquire();

    release?.();
    release?.();

    expect(gate.tryAcquire()).toBeTypeOf("function");
    expect(gate.tryAcquire()).toBeNull();
  });

  it("guards fallback transports with the shared capacity and releases after use", async () => {
    const gate = new VoiceUploadAdmissionGate(1);
    const release = gate.tryAcquire();

    await expect(Effect.runPromise(gate.run(Effect.succeed("blocked")))).rejects.toThrow(
      VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE,
    );
    release?.();
    await expect(Effect.runPromise(gate.run(Effect.succeed("accepted")))).resolves.toBe("accepted");
    expect(gate.tryAcquire()).toBeTypeOf("function");
  });
});
