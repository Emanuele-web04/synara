// FILE: CodeModeRepl.tsx
// Purpose: The code-mode REPL surface — a multi-line program editor, a streaming
//          log, structured result rendering, approval cards for mutating host
//          calls, and resume for runs the server parked.
// Layer: Route-level screen (mounted at /code).
// Exports: CodeModeRepl

import { useCallback, useEffect, useRef, useState } from "react";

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
import { cn, isMacNavigatorPlatform, randomUUID } from "~/lib/utils";
import { CodeModeValueView } from "~/components/codeMode/CodeModeValue";
import {
  applyIndent,
  canCancel,
  canResume,
  describeRunStatus,
  formatLogLine,
  isHistoryShortcut,
  isRunActive,
  isRunShortcut,
  needsRunRefresh,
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
  // A late poll or event for the same cancellation must not undo a confirmed exit.
  if (current.status === "cancelled" && current.terminalStatus === "stopped") return current;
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
  const [watchFailed, setWatchFailed] = useState(false);
  const [watchAttempt, setWatchAttempt] = useState(0);
  const draft = useRef("");
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [acting, setActing] = useState(false);
  const activeId = run && needsRunRefresh(run) ? run.id : null;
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
            (needsRunRefresh(candidate) || canCancel(candidate) || canResume(candidate)),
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
    let disposed = false;
    setWatchFailed(false);
    void codeMode.watch().catch(() => {
      if (!disposed) setWatchFailed(true);
    });
    return () => {
      disposed = true;
      void codeMode.unwatch?.().catch(() => undefined);
    };
  }, [codeMode, watchAttempt]);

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
          current &&
          isRunActive(current) &&
          current.id === event.runId &&
          current.id === selectedRun.current?.id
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
          current &&
          isRunActive(current) &&
          current.id === event.runId &&
          current.id === selectedRun.current?.id
            ? {
                ...current,
                status: event.call.status === "running" ? "waiting" : "running",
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

  // Reconnecting the stream does not replay missed events. Reconcile only
  // the selected, active run, with at most one outstanding request.
  useEffect(() => {
    setRefreshFailed(false);
    if (!codeMode || !activeId) return;
    let disposed = false;
    let loading = false;
    const refresh = async () => {
      if (loading || document.hidden || selectedRun.current?.id !== activeId) return;
      loading = true;
      try {
        const latest = await codeMode.get({ runId: activeId });
        if (disposed || selectedRun.current?.id !== activeId) return;
        setRefreshFailed(false);
        setRun((current) => {
          if (!current || current.id !== activeId || !needsRunRefresh(current)) return current;
          // Streamed logs can outlive the server's last durable snapshot.
          // Keep them without hiding an interruption after a server restart.
          if ((current.logs.at(-1)?.seq ?? -1) > (latest.logs.at(-1)?.seq ?? -1)) {
            if (isRunActive(latest) && !canResume(latest)) return current;
            return applyRunProjection(current, { ...latest, logs: current.logs });
          }
          return applyRunProjection(current, latest);
        });
      } catch {
        if (!disposed) setRefreshFailed(true);
      } finally {
        loading = false;
      }
    };
    const timer = window.setInterval(refresh, 3000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [activeId, codeMode]);

  const lastLogSeq = run?.logs.at(-1)?.seq;
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [run?.id, lastLogSeq]);

  const rememberHistory = useCallback((entry: ReplHistoryEntry) => {
    setHistory((current) => {
      const next = recordHistory(current, entry);
      writeHistory(storageOrNull(), next);
      return next;
    });
  }, []);

  const start = useCallback(async () => {
    if (!codeMode || activeId || acting || startInFlight.current || code.trim().length === 0)
      return;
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
  }, [activeId, acting, code, codeMode, rememberHistory]);

  const updateRun = async (request: () => Promise<CodeModeRun>) => {
    if (!run || acting || selectedRun.current?.id !== run.id) return;
    setActing(true);
    setError(null);
    try {
      const next = await request();
      if (selectedRun.current?.id === run.id) {
        setRun((current) => applyRunProjection(current, next));
      }
    } catch (cause) {
      if (selectedRun.current?.id === run.id) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setActing(false);
    }
  };

  const recallHistory = useCallback(
    (direction: "previous" | "next") => {
      if (history.length === 0) return;
      if (historyCursor === null) {
        if (direction === "next") return;
        draft.current = code;
      }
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
        setCode(draft.current);
        return;
      }
      setHistoryCursor(nextCursor);
      setCode(history[nextCursor]?.code ?? "");
    },
    [code, history, historyCursor],
  );

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing) return;
      const target = event.currentTarget;
      if (isRunShortcut(event)) {
        event.preventDefault();
        void start();
        return;
      }
      // A plain caret leaves Tab and Shift-Tab available for keyboard navigation.
      if (event.key === "Tab" && target.selectionStart !== target.selectionEnd) {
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
      if (event.shiftKey || target.selectionStart !== target.selectionEnd) return;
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

  const approval = run && isRunActive(run) ? pendingApproval(run) : null;
  let statusLabel = run ? describeRunStatus(run) : "Ready";
  if (busy && !activeId) statusLabel = "Starting…";
  else if (approval) statusLabel = "Approval needed";
  else if (run?.status === "waiting" && canResume(run)) statusLabel = "Paused";

  if (!codeMode) {
    return (
      <div className="flex h-full items-center justify-center p-8 text-ui-sm text-muted-foreground">
        This server does not offer code mode. Update Synara to use the REPL.
      </div>
    );
  }

  const decide = (decision: "accept" | "decline") => {
    if (!run || !approval) return;
    void updateRun(() =>
      codeMode.approve({
        runId: run.id,
        requestId: approval.requestId,
        decision,
        threadId: run.threadId,
      }),
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-auto p-4">
      <header className="flex flex-wrap items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-ui-lg font-medium">Code mode</h1>
          <p className="text-ui-xs text-muted-foreground">
            Programs run on the connected server. Review each request before allowing changes.
          </p>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span
            role="status"
            className={cn(
              "text-ui-xs text-muted-foreground",
              run?.status === "failed" && "text-destructive",
              run?.status === "waiting" && "text-amber-700 dark:text-amber-400",
            )}
          >
            {statusLabel}
            {refreshFailed ? " · reconnecting…" : ""}
          </span>
          {run && canCancel(run) ? (
            <Button
              variant="outline"
              size="sm"
              disabled={acting}
              onClick={() => void updateRun(() => codeMode.cancel({ runId: run.id }))}
            >
              {run.status === "interrupted" ? "Cancel command" : "Cancel"}
            </Button>
          ) : null}
          {run && !approval && canResume(run) ? (
            <Button
              variant="outline"
              size="sm"
              disabled={acting || busy}
              onClick={() => void updateRun(() => codeMode.resume({ runId: run.id }))}
            >
              Resume
            </Button>
          ) : null}
          <Button
            size="sm"
            onClick={() => void start()}
            disabled={busy || acting || activeId !== null || code.trim().length === 0}
            aria-keyshortcuts="Meta+Enter Control+Enter"
          >
            Run {isMacNavigatorPlatform() ? "⌘↵" : "Ctrl+Enter"}
          </Button>
        </div>
      </header>

      {watchFailed ? (
        <div role="alert" className="flex items-center gap-2 text-ui-sm text-destructive">
          Live updates are unavailable.
          <Button variant="outline" size="sm" onClick={() => setWatchAttempt((n) => n + 1)}>
            Retry
          </Button>
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="break-words text-ui-sm text-destructive">
          {error}
        </div>
      ) : null}

      <div className="grid flex-1 grid-cols-[minmax(0,1fr)] gap-3 lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex min-h-0 flex-col gap-3 lg:overflow-auto">
          <textarea
            ref={editorRef}
            value={code}
            spellCheck={false}
            placeholder={EXAMPLE_PROGRAM}
            onChange={(event) => {
              setCode(event.target.value);
              setHistoryCursor(null);
            }}
            onKeyDown={onKeyDown}
            className="min-h-40 flex-1 resize-none rounded-md border border-border/60 bg-background p-3 font-mono text-ui-xs leading-5 outline-none focus-visible:border-ring"
            aria-label="Program"
          />

          {approval ? (
            <div className="shrink-0 rounded-md border border-border p-3 text-ui-xs">
              <div role="status" className="font-medium">
                {approval.name}
              </div>
              <pre className="mt-1 max-h-48 overflow-auto font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
                {approval.summary}
              </pre>
              <div className="mt-2 flex gap-2">
                <Button size="sm" disabled={acting || watchFailed} onClick={() => decide("accept")}>
                  Allow once
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={acting || watchFailed}
                  onClick={() => decide("decline")}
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
            <div role="alert" className="break-words font-mono text-ui-xs text-destructive">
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
                        editorRef.current?.focus();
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
