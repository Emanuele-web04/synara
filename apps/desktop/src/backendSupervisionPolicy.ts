export const BACKEND_RESTART_BASE_DELAY_MS = 500;
export const BACKEND_RESTART_MAX_DELAY_MS = 10_000;

/** A failing start can write a full pre-migration backup each time, so stop respawning after 5 attempts (~7.5s of backoff). */
export const BACKEND_MAX_CONSECUTIVE_START_FAILURES = 5;

export const BACKEND_FAILURE_OUTPUT_TAIL_CHARS = 8_192;
const BACKEND_FAILURE_SUMMARY_MAX_LINES = 8;

export function backendRestartDelayMs(attempt: number): number {
  const step = Math.max(1, Math.floor(attempt)) - 1;
  return Math.min(BACKEND_RESTART_BASE_DELAY_MS * 2 ** step, BACKEND_RESTART_MAX_DELAY_MS);
}

export type BackendCrashResponse =
  | { readonly kind: "ignore" }
  | { readonly kind: "recover-migration" }
  | { readonly kind: "retry"; readonly delayMs: number; readonly attempt: number }
  | { readonly kind: "give-up"; readonly failures: number };

export interface BackendStartFailureInput {
  readonly quitting: boolean;
  readonly restartPending: boolean;
  readonly migrationRecoveryMarkerPresent: boolean;
}

/** Spawning nearly always succeeds, so clear the counter on readiness, never on spawn, or the backoff stays at its first step. */
export class BackendSupervisionPolicy {
  private failures = 0;
  private givenUp = false;
  private migrationRecoveryPrompted = false;

  get consecutiveFailures(): number {
    return this.failures;
  }

  get hasGivenUp(): boolean {
    return this.givenUp;
  }

  get hasPromptedMigrationRecovery(): boolean {
    return this.migrationRecoveryPrompted;
  }

  reset(): void {
    this.failures = 0;
    this.givenUp = false;
  }

  recordReadiness(): void {
    this.reset();
  }

  respondToStartFailure(input: BackendStartFailureInput): BackendCrashResponse {
    if (input.quitting || input.restartPending) {
      return { kind: "ignore" };
    }

    if (input.migrationRecoveryMarkerPresent && !this.migrationRecoveryPrompted) {
      this.migrationRecoveryPrompted = true;
      return { kind: "recover-migration" };
    }

    if (this.givenUp) {
      return { kind: "give-up", failures: this.failures };
    }

    this.failures += 1;
    if (this.failures >= BACKEND_MAX_CONSECUTIVE_START_FAILURES) {
      this.givenUp = true;
      return { kind: "give-up", failures: this.failures };
    }

    return {
      kind: "retry",
      delayMs: backendRestartDelayMs(this.failures),
      attempt: this.failures,
    };
  }
}

export class BackendOutputTailDetector {
  private chunks: string[] = [];
  private head = 0;
  private length = 0;

  push(chunk: unknown): void {
    const raw = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    const text = raw.includes("\r") ? raw.replace(/\r/g, "") : raw;
    if (text.length === 0) return;
    if (text.length >= BACKEND_FAILURE_OUTPUT_TAIL_CHARS) {
      this.chunks = [text.slice(-BACKEND_FAILURE_OUTPUT_TAIL_CHARS)];
      this.head = 0;
      this.length = BACKEND_FAILURE_OUTPUT_TAIL_CHARS;
      return;
    }
    this.chunks.push(text);
    this.length += text.length;
    while (
      this.length - (this.chunks[this.head]?.length ?? 0) >=
      BACKEND_FAILURE_OUTPUT_TAIL_CHARS
    ) {
      this.length -= this.chunks[this.head]?.length ?? 0;
      this.chunks[this.head] = "";
      this.head += 1;
    }
    if (this.head > 64 && this.head * 2 > this.chunks.length) {
      this.chunks = this.chunks.slice(this.head);
      this.head = 0;
    }
  }

  read(): string {
    const tail = this.chunks.slice(this.head).join("");
    return tail.length > BACKEND_FAILURE_OUTPUT_TAIL_CHARS
      ? tail.slice(-BACKEND_FAILURE_OUTPUT_TAIL_CHARS)
      : tail;
  }
}

export function summarizeBackendFailureOutput(
  output: string,
  maxLines: number = BACKEND_FAILURE_SUMMARY_MAX_LINES,
): string {
  const lines = output
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) {
    return "";
  }

  let errorIndex = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (line !== undefined && /error/i.test(line)) {
      errorIndex = index;
      break;
    }
  }

  const start = errorIndex >= 0 ? errorIndex : Math.max(0, lines.length - maxLines);
  return lines.slice(start, start + maxLines).join("\n");
}
