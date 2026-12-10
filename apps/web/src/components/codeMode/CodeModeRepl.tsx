// FILE: CodeModeRepl.tsx
// Purpose: The code-mode REPL surface — a multi-line program editor, a streaming
//          log, structured result rendering, approval cards for mutating host
//          calls, and resume for runs the server parked.
// Layer: Route-level screen (mounted at /code).
// Exports: CodeModeRepl

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CODEMODE_LOG_MAX_ENTRIES } from "@synara/contracts";
import type {
  CodeModeCatalogResult,
  CodeModeLogEntry,
  CodeModeRun,
  CodeModeRunId,
  CodeModeStreamEvent,
} from "@synara/contracts";

import { readNativeApi } from "~/nativeApi";
import { Button } from "~/components/ui/button";
import { cn, randomUUID } from "~/lib/utils";
import { CodeModeValueView } from "~/components/codeMode/CodeModeValue";
import {
  applyIndent,
  canCancel,
  canResume,
  describeRunStatus,
  formatLogLine,
  isHistoryShortcut,
  isRunShortcut,
  pendingApproval,
  readHistory,
  recordHistory,
  summarizeCode,
  writeHistory,
  type ReplHistoryEntry,
} from "~/components/codeMode/replLogic";

const EXAMPLE_PROGRAM = `// Programs run in a confined interpreter: no fs, net or process.
// Every capability below is a typed host function; mutating calls ask first.
const status = await git.status();
console.log("branch", status.branch);

const notes = await files.list(".");
console.log(notes.length, "entries in the workspace");

return { branch: status.branch, clean: status.clean, entries: notes.length };`;

function storageOrNull(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

const LOG_LEVEL_CLASS: Record<CodeModeLogEntry["level"], string> = {
  debug: "text-muted-foreground",
  log: "text-foreground",
  info: "text-foreground",
  warn: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
};

function applyRunProjection(current: CodeModeRun | null, next: CodeModeRun): CodeModeRun {
  if (current?.id !== next.id) return next;
  if (current.updatedAt > next.updatedAt) return current;
  // An RPC reply can share its timestamp with a completed event from the same run.
  if (current.finishedAt !== null && next.finishedAt === null) return current;
  return next;
}

export function CodeModeRepl() {
  const api = readNativeApi();
  const codeMode = api?.codeMode;
  const [catalog, setCatalog] = useState<CodeModeCatalogResult | null>(null);
  const [run, setRun] = useState<CodeModeRun | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<ReadonlyArray<ReplHistoryEntry>>(() =>
    readHistory(storageOrNull()),
  );
  const [historyCursor, setHistoryCursor] = useState<number | null>(null);
  const selectedRun = useRef<{ id: string; announced: boolean } | null>(null);
  const startInFlight = useRef(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!codeMode) return;
    let cancelled = false;
    void codeMode
      .catalog()
      .then((result) => {
        if (!cancelled) setCatalog(result);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [codeMode]);

  // Reconnect: the newest parked run is offered back instead of lost.
  useEffect(() => {
    if (!codeMode) return;
    let cancelled = false;
    void codeMode
      .list({ limit: 20 })
      .then(({ runs }) => {
        if (cancelled) return;
        const parked = runs.find(
          (candidate) =>
            candidate.threadId === null &&
            (candidate.status === "waiting" || candidate.status === "interrupted"),
        );
        if (parked && selectedRun.current === null && !editorRef.current?.value) {
          selectedRun.current = { id: parked.id, announced: true };
          setRun(parked);
          setCode(parked.code);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [codeMode]);

  // The event stream exists only while this surface is mounted: the server
  // admits a bounded number of streams per client.
  useEffect(() => {
    if (!codeMode?.watch) return;
    void codeMode.watch().catch(() => undefined);
    return () => {
      void codeMode.unwatch?.().catch(() => undefined);
    };
  }, [codeMode]);

  useEffect(() => {
    if (!codeMode) return;
    return codeMode.onEvent((event: CodeModeStreamEvent) => {
      if (event.type === "run-changed") {
        const selection = selectedRun.current;
        if (selection?.id === event.run.id) {
          selection.announced = true;
          setRun((current) => applyRunProjection(current, event.run));
        }
        return;
      }
      if (event.type === "log") {
        setRun((current) =>
          current &&
          current.id === event.runId &&
          current.id === selectedRun.current?.id &&
          !current.logs.some((entry) => entry.seq === event.entry.seq)
            ? {
                ...current,
                logs: [...current.logs, event.entry]
                  .toSorted((left, right) => left.seq - right.seq)
                  .slice(-CODEMODE_LOG_MAX_ENTRIES),
              }
            : current,
        );
        return;
      }
      if (event.type === "approval") {
        setRun((current) =>
          current && current.id === event.runId && current.id === selectedRun.current?.id
            ? {
                ...current,
                approvals: [
                  ...current.approvals.filter(
                    (entry) => entry.requestId !== event.request.requestId,
                  ),
                  event.request,
                ],
              }
            : current,
        );
        return;
      }
      if (event.type === "host-call") {
        setRun((current) =>
          current && current.id === event.runId && current.id === selectedRun.current?.id
            ? {
                ...current,
                pendingHostCall:
                  event.call.status === "running"
                    ? {
                        key: event.call.key,
                        name: event.call.name,
                        args: event.call.args,
                        startedAt: event.call.at,
                      }
                    : null,
              }
            : current,
        );
      }
    });
  }, [codeMode]);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [run?.logs.length]);

  const rememberHistory = useCallback((entry: ReplHistoryEntry) => {
    setHistory((current) => {
      const next = recordHistory(current, entry);
      writeHistory(storageOrNull(), next);
      return next;
    });
  }, []);

  const start = useCallback(async () => {
    if (!codeMode || startInFlight.current || code.trim().length === 0) return;
    startInFlight.current = true;
    const clientRunId = randomUUID() as CodeModeRunId;
    const previousSelection = selectedRun.current;
    const selection = { id: clientRunId, announced: false };
    selectedRun.current = selection;
    setBusy(true);
    setError(null);
    try {
      const started = await codeMode.start({ code, title: summarizeCode(code), clientRunId });
      selectedRun.current = { id: started.id, announced: true };
      setRun((current) => applyRunProjection(current, started));
      rememberHistory({ code, runId: started.id, at: new Date().toISOString() });
      setHistoryCursor(null);
    } catch (cause) {
      if (!selection.announced) selectedRun.current = previousSelection;
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      startInFlight.current = false;
      setBusy(false);
    }
  }, [code, codeMode, rememberHistory]);

  const cancel = useCallback(async () => {
    if (!codeMode || !run) return;
    try {
      const cancelled = await codeMode.cancel({ runId: run.id as CodeModeRunId });
      if (selectedRun.current?.id === run.id) {
        setRun((current) => applyRunProjection(current, cancelled));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [codeMode, run]);

  const resume = useCallback(async () => {
    if (!codeMode || !run) return;
    try {
      const resumed = await codeMode.resume({ runId: run.id as CodeModeRunId });
      if (selectedRun.current?.id === run.id) {
        setRun((current) => applyRunProjection(current, resumed));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [codeMode, run]);

  const decide = useCallback(
    async (requestId: string, decision: "accept" | "decline") => {
      if (!codeMode || !run) return;
      try {
        const approved = await codeMode.approve({
          runId: run.id as CodeModeRunId,
          requestId,
          decision,
          threadId: run.threadId,
        });
        if (selectedRun.current?.id === run.id) {
          setRun((current) => applyRunProjection(current, approved));
        }
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [codeMode, run],
  );

  const recallHistory = useCallback(
    (direction: "previous" | "next") => {
      if (history.length === 0) return;
      const nextCursor =
        historyCursor === null
          ? direction === "previous"
            ? 0
            : null
          : direction === "previous"
            ? Math.min(historyCursor + 1, history.length - 1)
            : historyCursor - 1;
      if (nextCursor === null || nextCursor < 0) {
        setHistoryCursor(null);
        setCode("");
        return;
      }
      setHistoryCursor(nextCursor);
      setCode(history[nextCursor]?.code ?? "");
    },
    [history, historyCursor],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const target = event.currentTarget;
      if (isRunShortcut(event)) {
        event.preventDefault();
        void start();
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const next = applyIndent(
          target.value,
          target.selectionStart,
          target.selectionEnd,
          event.shiftKey ? "outdent" : "indent",
        );
        setCode(next.value);
        requestAnimationFrame(() => {
          target.setSelectionRange(next.selectionStart, next.selectionEnd);
        });
        return;
      }
      const recall = isHistoryShortcut(event, {
        atStart: target.selectionStart === 0 && target.selectionEnd === 0,
        atEnd: target.selectionStart === target.value.length,
      });
      if (recall) {
        event.preventDefault();
        recallHistory(recall);
      }
    },
    [recallHistory, start],
  );

  const approval = useMemo(() => (run ? pendingApproval(run) : null), [run]);
  const statusLabel = run ? describeRunStatus(run) : "Ready";

  if (!codeMode) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-ui-sm text-muted-foreground">
        This server does not offer code mode. Update Synara to use the REPL.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 p-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-ui-lg font-medium">Code mode</h1>
          <p className="text-ui-xs text-muted-foreground">
            Programs run on this machine in a confined interpreter. Files, git, terminal and threads
            arrive only as host functions, and anything that mutates asks for approval first.
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <span
            className={cn(
              "rounded-full border border-border/60 px-2 py-0.5 text-ui-xs",
              run?.status === "failed" && "border-red-500/40 text-red-600 dark:text-red-400",
              run?.status === "waiting" && "border-amber-500/40 text-amber-600 dark:text-amber-400",
            )}
          >
            {statusLabel}
          </span>
          {run && canCancel(run) ? (
            <Button variant="outline" size="sm" onClick={() => void cancel()}>
              Cancel
            </Button>
          ) : null}
          {run && canResume(run) ? (
            <Button variant="outline" size="sm" onClick={() => void resume()}>
              Resume
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => void start()}
            disabled={busy || code.trim().length === 0}
          >
            Run ⌘↵
          </Button>
        </div>
      </header>

      {error ? (
        <div className="rounded-md border border-red-500/40 bg-red-500/5 px-3 py-2 text-ui-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      ) : null}

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-h-0 flex-col gap-3">
          <textarea
            ref={editorRef}
            value={code}
            spellCheck={false}
            placeholder={EXAMPLE_PROGRAM}
            onChange={(event) => setCode(event.target.value)}
            onKeyDown={onKeyDown}
            className="min-h-40 flex-1 resize-none rounded-md border border-border/60 bg-background p-3 font-mono text-ui-xs leading-5 outline-none focus-visible:border-ring"
            aria-label="Program"
          />

          {approval ? (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-ui-xs">
              <div className="font-medium">Approval needed</div>
              <p className="mt-1 text-muted-foreground">{approval.summary}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void decide(approval.requestId, "accept")}>
                  Allow once
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void decide(approval.requestId, "decline")}
                >
                  Decline
                </Button>
              </div>
            </div>
          ) : null}

          <div
            ref={logRef}
            className="max-h-64 min-h-24 overflow-auto rounded-md border border-border/60 bg-muted/20 p-2 font-mono text-ui-xs leading-5"
            aria-live="polite"
          >
            {run?.logs.length ? (
              run.logs.map((entry) => (
                <div
                  key={entry.seq}
                  className={cn("whitespace-pre-wrap", LOG_LEVEL_CLASS[entry.level])}
                >
                  {formatLogLine(entry)}
                </div>
              ))
            ) : (
              <span className="text-muted-foreground">
                console.log output from the program appears here as it runs.
              </span>
            )}
            {run?.status === "running" && run.pendingHostCall ? (
              <div className="text-muted-foreground">waiting on {run.pendingHostCall.name}…</div>
            ) : null}
          </div>

          {run?.error ? (
            <div className="rounded-md border border-red-500/40 bg-red-500/5 p-2 font-mono text-ui-xs text-red-700 dark:text-red-300">
              <div className="font-semibold">
                {run.error.kind}
                {run.error.line ? ` · line ${run.error.line}:${run.error.column ?? 0}` : ""}
              </div>
              <pre className="mt-1 whitespace-pre-wrap">{run.error.message}</pre>
            </div>
          ) : null}

          {run?.value ? <CodeModeValueView value={run.value} /> : null}
        </div>

        <aside className="flex min-h-0 flex-col gap-3 overflow-auto">
          <section>
            <h2 className="mb-1 text-ui-xs font-medium uppercase tracking-wide text-muted-foreground">
              History
            </h2>
            {history.length === 0 ? (
              <p className="text-ui-xs text-muted-foreground">Programs you run are kept here.</p>
            ) : (
              <ul className="space-y-1">
                {history.map((entry) => (
                  <li key={`${entry.code}-${entry.at}`}>
                    <button
                      type="button"
                      className="w-full truncate rounded px-2 py-1 text-left font-mono text-ui-xs hover:bg-muted"
                      title={entry.code}
                      onClick={() => {
                        setCode(entry.code);
                        setHistoryCursor(null);
                      }}
                    >
                      {summarizeCode(entry.code, 48)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h2 className="mb-1 text-ui-xs font-medium uppercase tracking-wide text-muted-foreground">
              Host functions
            </h2>
            <ul className="space-y-1 text-ui-xs">
              {(catalog?.hostFunctions ?? []).map((entry) => (
                <li key={entry.name} className="rounded border border-border/50 px-2 py-1">
                  <div className="flex items-center gap-2">
                    <code className="font-mono">{entry.name}</code>
                    <span
                      className={cn(
                        "ml-auto rounded px-1 text-ui-xs uppercase",
                        entry.policy === "mutating"
                          ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {entry.policy === "mutating" ? "asks" : "read"}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{entry.description}</p>
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
