/** The run was cancelled by the user (or its client went away). */
export class CodeModeRunCancelledError extends Error {
  readonly code = "run_cancelled";
  constructor() {
    super("The run was cancelled.");
    this.name = "CodeModeRunCancelledError";
  }
}

/** The run rejected the request: it is not in a state where this is allowed. */
export class CodeModeRunStateError extends Error {
  readonly code = "run_state";
  constructor(message: string) {
    super(message);
    this.name = "CodeModeRunStateError";
  }
}

/** No run with this id in this server's store. */
export class CodeModeRunNotFoundError extends Error {
  readonly code = "run_not_found";
  constructor(runId: string) {
    super(`No code-mode run ${runId}.`);
    this.name = "CodeModeRunNotFoundError";
  }
}

/** A host function refused the call: bad arguments, a confined path escape, a missing tool. */
export class CodeModeHostCallError extends Error {
  readonly code = "host_call";
  /** Passed to the program as the error's `kind`, so `catch` blocks can branch on it. */
  readonly kind: string;
  readonly suggestions: ReadonlyArray<string>;
  constructor(kind: string, message: string, suggestions: ReadonlyArray<string> = []) {
    super(message);
    this.name = "CodeModeHostCallError";
    this.kind = kind;
    this.suggestions = suggestions;
  }
}
