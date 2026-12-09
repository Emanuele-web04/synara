// FILE: runningChatsQuitConfirmation.ts
// Purpose: Lists in-progress chats and builds the desktop quit confirmation copy.
// Layer: UI logic helper
// Depends on: Sidebar-equivalent "working" signals (running/connecting/live tail).

import { t } from "~/i18n";

export interface RunningChatQuitCandidate {
  readonly id: string;
  readonly title: string;
  readonly hasLiveTailWork?: boolean | undefined;
  readonly pendingBackgroundWorkCount?: number | undefined;
  readonly session?: { readonly status?: string | null } | null | undefined;
}

export interface RunningChatQuitSummary {
  readonly id: string;
  readonly title: string;
  readonly backgroundOnly?: true;
}

export interface RunningChatsQuitCopy {
  readonly title: string;
  readonly description: string;
  readonly resumeLabel: string | null;
  readonly backgroundWarning: string | null;
  readonly stayLabel: string;
  readonly quitLabel: string;
}

/** Bounded wait for the server to record the resume intent; quit must stay snappy. */
export const QUIT_RESUME_PREPARE_TIMEOUT_MS = 1500;

function runningChatDisplayTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : t("workspace:searchPalette_untitledThread");
}

export function isRunningChatForQuit(thread: {
  readonly hasLiveTailWork?: boolean | undefined;
  readonly pendingBackgroundWorkCount?: number | undefined;
  readonly session?: { readonly status?: string | null } | null | undefined;
}): boolean {
  if (thread.hasLiveTailWork === true) {
    return true;
  }
  // A settled turn can still own background work, and quitting stops it.
  if ((thread.pendingBackgroundWorkCount ?? 0) > 0) {
    return true;
  }
  const status = thread.session?.status;
  return status === "running" || status === "connecting" || status === "starting";
}

export function listRunningChatsForQuit(
  threads: ReadonlyArray<RunningChatQuitCandidate>,
): ReadonlyArray<RunningChatQuitSummary> {
  const seen = new Set<string>();
  const chats: RunningChatQuitSummary[] = [];
  for (const thread of threads) {
    if (seen.has(thread.id) || !isRunningChatForQuit(thread)) {
      continue;
    }
    seen.add(thread.id);
    const canResumeTurn =
      thread.hasLiveTailWork === true ||
      thread.session?.status === "running" ||
      thread.session?.status === "starting";
    chats.push({
      id: thread.id,
      title: runningChatDisplayTitle(thread.title),
      ...(!canResumeTurn ? { backgroundOnly: true as const } : {}),
    });
  }
  return chats.toSorted(compareRunningChatSummaries);
}

export function runningChatsQuitCopy(
  chats: ReadonlyArray<RunningChatQuitSummary>,
  appName = "Synara",
  translate: typeof t = t,
): RunningChatsQuitCopy {
  const resumableCount = chats.filter((chat) => !chat.backgroundOnly).length;
  return {
    title:
      chats.length === 0
        ? translate("workspace:quit_idleTitle", { appName })
        : translate("workspace:quit_runningTitle", { count: chats.length }),
    description:
      chats.length === 0
        ? translate("workspace:quit_idleDescription")
        : translate("workspace:quit_runningDescription", { appName }),
    resumeLabel:
      resumableCount > 0 ? translate("workspace:quit_resume", { count: resumableCount }) : null,
    backgroundWarning:
      resumableCount < chats.length ? translate("workspace:quit_backgroundWarning") : null,
    stayLabel: translate("common:form_cancel"),
    quitLabel: translate("workspace:quit_action"),
  };
}

/** The ordinary user turn dispatched on each remembered chat at the next launch. */
export function quitResumeContinuationPrompt(appName = "Synara"): string {
  return `${appName} was closed while this chat was still running. Continue where you left off.`;
}

export interface StopRunningChatsForQuitInput {
  readonly chats: ReadonlyArray<Pick<RunningChatQuitSummary, "id">>;
  readonly dispatchInterrupt: (threadId: string) => Promise<unknown> | unknown;
  /**
   * When set, ask the server to durably record the quit choice (it also
   * interrupts them) and wait for that acknowledgement. If resume was selected,
   * a missing acknowledgement must not turn it into an explicit user Stop.
   */
  readonly record?: {
    readonly resume?: boolean;
    readonly prepare: (threadIds: ReadonlyArray<string>) => Promise<unknown>;
    readonly timeoutMs?: number;
  };
}

export interface StopRunningChatsForQuitResult {
  /** True when the server acknowledged the quit record (and owns the interrupts). */
  readonly quitRecorded: boolean;
}

/** Wait for durable command admission and leave provider teardown with the server. */
export async function stopRunningChatsForQuit(
  input: StopRunningChatsForQuitInput,
): Promise<boolean> {
  if (input.chats.length === 0) {
    return true;
  }

  const resume = input.resume;
  if (resume) {
    const threadIds = input.chats.map((chat) => chat.id);
    const recorded = await withBoundedWait(
      () => resume.prepare(threadIds),
      resume.timeoutMs ?? QUIT_RESUME_PREPARE_TIMEOUT_MS,
    );
    if (recorded) {
      return true;
    }
  }

  return withBoundedWait(
    () => Promise.all(input.chats.map(async (chat) => input.dispatchInterrupt(chat.id))),
    QUIT_RESUME_PREPARE_TIMEOUT_MS,
  );
}

export async function stopRunningChatsForQuit(
  input: StopRunningChatsForQuitInput,
): Promise<StopRunningChatsForQuitResult> {
  if (input.chats.length === 0) {
    return { quitRecorded: false };
  }
  const threadIds = input.chats.map((chat) => chat.id);

  const record = input.record;
  if (record) {
    const recorded = await withBoundedWait(
      () => record.prepare(threadIds),
      record.timeoutMs ?? QUIT_RESUME_PREPARE_TIMEOUT_MS,
    );
    if (recorded || record.resume) {
      // Either the write already happened or restart recovery must decide. A
      // user Stop here would defeat either path, including a late success.
      return { quitRecorded: recorded };
    }
  }

  // Fire-and-forget: the window must close as soon as the outcome is known, and an
  // interrupt RPC against an unresponsive server could otherwise hold quit for its
  // full transport timeout.
  for (const threadId of threadIds) {
    void new Promise((resolve) => resolve(input.dispatchInterrupt(threadId))).catch(() => {});
  }
  return { quitRecorded: false };
}

/** Resolves true only when `run` settles successfully within `timeoutMs`. */
async function withBoundedWait(run: () => Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(run)
        .then(
          () => true,
          () => false,
        ),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function compareRunningChatSummaries(
  left: RunningChatQuitSummary,
  right: RunningChatQuitSummary,
): number {
  const byTitle = left.title.localeCompare(right.title);
  if (byTitle !== 0) {
    return byTitle;
  }
  return left.id.localeCompare(right.id);
}
