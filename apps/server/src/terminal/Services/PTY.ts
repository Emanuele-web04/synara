/**
 * PtyAdapter - Terminal PTY adapter service contract.
 *
 * Defines the process primitives required by terminal session management
 * without binding to a specific PTY implementation.
 *
 * @module PtyAdapter
 */
import { Effect, Schema, ServiceMap } from "effect";

export class PtySpawnError extends Schema.TaggedErrorClass<PtySpawnError>()("PtySpawnError", {
  adapter: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect),
}) {}

export interface PtyExitEvent {
  exitCode: number;
  signal: number | null;
}

export interface PtyProcess {
  readonly pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  /** Pause reading from the PTY (backpressure). No-op if unsupported. */
  pause(): void;
  /** Resume reading from the PTY after a pause. No-op if unsupported. */
  resume(): void;
  onData(callback: (data: string) => void): () => void;
  onExit(callback: (event: PtyExitEvent) => void): () => void;
}

export interface PtySpawnInput {
  shell: string;
  args?: string[];
  /** Preserve an already prepared Windows command line without C-runtime quoting. */
  windowsVerbatimArguments?: true;
  cwd: string;
  cols: number;
  rows: number;
  env: NodeJS.ProcessEnv;
}

export interface PtyAdapterShape {
  spawn(input: PtySpawnInput): Effect.Effect<PtyProcess, PtySpawnError>;
}

export class PtyAdapter extends ServiceMap.Service<PtyAdapter, PtyAdapterShape>()(
  "synara/terminal/Services/PTY/PtyAdapter",
) {}
