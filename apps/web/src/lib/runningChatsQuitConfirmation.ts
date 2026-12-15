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

export function quitResumeContinuationPrompt(appName = "Synara"): string {
  return `${appName} was closed while this chat was still running. Continue where you left off.`;
}

export interface StopRunningChatsForQuitInput {
  readonly chats: ReadonlyArray<Pick<RunningChatQuitSummary, "id">>;
  readonly dispatchInterrupt: (threadId: string) => Promise<unknown> | unknown;
  readonly record?: {
    readonly resume?: boolean;
    readonly prepare: (threadIds: ReadonlyArray<string>) => Promise<unknown>;
    readonly timeoutMs?: number;
  };
}

export interface StopRunningChatsForQuitResult {
  readonly quitRecorded: boolean;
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
      return { quitRecorded: recorded };
    }
  }

  // An interrupt RPC against an unresponsive server could hold quit for its full transport timeout.
  for (const threadId of threadIds) {
    void new Promise((resolve) => resolve(input.dispatchInterrupt(threadId))).catch(() => {});
  }
  return { quitRecorded: false };
}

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
