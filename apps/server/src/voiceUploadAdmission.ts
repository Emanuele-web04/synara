// FILE: voiceUploadAdmission.ts
// Purpose: Bounds voice uploads and restricts them to supported provider accounts.
// Layer: Server transport utility
// Exports: VoiceUploadAdmissionGate, voiceUploadAdmissionGate

import type { ServerSettings, ServerVoiceTranscriptionInput } from "@synara/contracts";
import {
  resolveProviderInstance,
  type ResolvedProviderInstance,
} from "@synara/shared/providerInstances";
import { Effect } from "effect";

const MAX_CONCURRENT_VOICE_UPLOADS = 2;
export const VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE =
  "Too many voice uploads are already in progress. Try again shortly.";

export function resolveVoiceUploadProviderInstance(
  settings: ServerSettings,
  input: Pick<ServerVoiceTranscriptionInput, "provider" | "providerInstanceId">,
): Effect.Effect<ResolvedProviderInstance, Error> {
  const instance = resolveProviderInstance(settings, {
    provider: input.provider,
    ...(input.providerInstanceId ? { instanceId: input.providerInstanceId } : {}),
  });
  if (!instance || instance.driver !== input.provider || !instance.enabled) {
    return Effect.fail(
      new Error(
        `Voice transcription provider instance '${input.providerInstanceId ?? input.provider}' is unavailable.`,
      ),
    );
  }
  if (instance.raw.managedAccount) {
    return Effect.fail(
      new Error("Voice transcription is unavailable for managed provider accounts."),
    );
  }
  return Effect.succeed(instance);
}

export class VoiceUploadAdmissionGate {
  private active = 0;

  constructor(private readonly maxConcurrent: number) {
    if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new Error("Voice upload concurrency must be a positive integer.");
    }
  }

  tryAcquire(): (() => void) | null {
    if (this.active >= this.maxConcurrent) {
      return null;
    }
    this.active += 1;
    let released = false;
    return () => {
      if (released) {
        return;
      }
      released = true;
      this.active -= 1;
    };
  }

  run<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E | Error, R> {
    const acquire = Effect.sync(() => this.tryAcquire()).pipe(
      Effect.flatMap((release) =>
        release
          ? Effect.succeed(release)
          : Effect.fail(new Error(VOICE_UPLOAD_CAPACITY_ERROR_MESSAGE)),
      ),
    );
    return Effect.acquireUseRelease(
      acquire,
      () => effect,
      (release) => Effect.sync(release),
    );
  }
}

export const voiceUploadAdmissionGate = new VoiceUploadAdmissionGate(MAX_CONCURRENT_VOICE_UPLOADS);
