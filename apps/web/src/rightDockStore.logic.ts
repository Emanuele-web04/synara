import { isPinnedSiteId, PINNED_SITE_IDS, type PinnedSiteId } from "@synara/shared/browserSession";
import { arrayMove } from "@dnd-kit/sortable";
import type { ProjectId, ThreadId, TurnId } from "@synara/contracts";
import { resolveTabAfterClose } from "./lib/tabStrip";
import { isPlainObject, sanitizeStringKeyedRecord } from "./persistedRecord";

const RIGHT_DOCK_PANE_KINDS = [
  "browser",
  ...PINNED_SITE_IDS,
  "device",
  "diff",
  "explorer",
  "file",
  "terminal",
  "sidechat",
  "git",
  "pullRequest",
  "subagents",
  "canvas",
  "artifact",
  "backgroundTasks",
  "swarm",
] as const;

export type RightDockPaneKind = (typeof RIGHT_DOCK_PANE_KINDS)[number];
export type PullRequestInitialTab = "summary" | "timeline" | "code";

const RIGHT_DOCK_PANE_KIND_SET: ReadonlySet<string> = new Set(RIGHT_DOCK_PANE_KINDS);

export interface RightDockPane {
  id: string;
  kind: RightDockPaneKind;
  threadId: ThreadId | null;
  diffTurnId: TurnId | null;
  diffFilePath: string | null;
  filePath: string | null;
  pullRequestProjectId: ProjectId | null;
  pullRequestRepository: string | null;
  pullRequestNumber: number | null;
  pullRequestInitialTab: PullRequestInitialTab | null;
  artifactId?: string | null;
  swarmId?: string | null;
  canvasWorkId?: string | null;
  canvasPageId?: string | null;
}

export const GITHUB_INBOX_DOCK_HOST_ID = "github-inbox";
export const canvasDockHostId = (workId: string): `canvas:${string}` => `canvas:${workId}`;
export type RightDockHostId =
  | ThreadId
  | typeof GITHUB_INBOX_DOCK_HOST_ID
  | ReturnType<typeof canvasDockHostId>;

export interface RightDockThreadState {
  open: boolean;
  panes: RightDockPane[];
  activePaneId: string | null;
}

const MULTI_INSTANCE_PANE_KINDS: ReadonlySet<RightDockPaneKind> = new Set(["file", "terminal"]);

const SINGLETON_PANE_KINDS: ReadonlySet<RightDockPaneKind> = new Set(
  RIGHT_DOCK_PANE_KINDS.filter((kind) => !MULTI_INSTANCE_PANE_KINDS.has(kind)),
);

export function isSingletonPaneKind(kind: RightDockPaneKind): boolean {
  return SINGLETON_PANE_KINDS.has(kind);
}

export function createDefaultRightDockState(): RightDockThreadState {
  return {
    open: false,
    panes: [],
    activePaneId: null,
  };
}

export function isRightDockPaneKind(value: unknown): value is RightDockPaneKind {
  return typeof value === "string" && RIGHT_DOCK_PANE_KIND_SET.has(value);
}

function sanitizePersistedPane(value: unknown): RightDockPane | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const candidate = value;
  if (typeof candidate.id !== "string" || !isRightDockPaneKind(candidate.kind)) {
    return null;
  }
  return {
    id: candidate.id,
    kind: candidate.kind,
    threadId: typeof candidate.threadId === "string" ? (candidate.threadId as ThreadId) : null,
    diffTurnId: typeof candidate.diffTurnId === "string" ? (candidate.diffTurnId as TurnId) : null,
    diffFilePath: typeof candidate.diffFilePath === "string" ? candidate.diffFilePath : null,
    filePath: typeof candidate.filePath === "string" ? candidate.filePath : null,
    pullRequestProjectId:
      typeof candidate.pullRequestProjectId === "string"
        ? (candidate.pullRequestProjectId as ProjectId)
        : null,
    pullRequestRepository:
      typeof candidate.pullRequestRepository === "string" ? candidate.pullRequestRepository : null,
    pullRequestNumber:
      typeof candidate.pullRequestNumber === "number" &&
      Number.isInteger(candidate.pullRequestNumber) &&
      candidate.pullRequestNumber > 0
        ? candidate.pullRequestNumber
        : null,
    pullRequestInitialTab:
      candidate.pullRequestInitialTab === "summary" ||
      candidate.pullRequestInitialTab === "timeline" ||
      candidate.pullRequestInitialTab === "code"
        ? candidate.pullRequestInitialTab
        : null,
    ...(candidate.kind === "artifact" &&
    typeof candidate.artifactId === "string" &&
    /^[a-f0-9]{32}$/.test(candidate.artifactId)
      ? { artifactId: candidate.artifactId }
      : {}),
    ...(candidate.kind === "swarm" && typeof candidate.swarmId === "string"
      ? { swarmId: candidate.swarmId }
      : {}),
    canvasWorkId: typeof candidate.canvasWorkId === "string" ? candidate.canvasWorkId : null,
    canvasPageId: typeof candidate.canvasPageId === "string" ? candidate.canvasPageId : null,
  };
}

export function sanitizeRightDockThreadState(value: unknown): RightDockThreadState {
  if (!isPlainObject(value)) {
    return createDefaultRightDockState();
  }
  const candidate = value;
  const sanitizedPanes = Array.isArray(candidate.panes)
    ? candidate.panes
        .map(sanitizePersistedPane)
        .filter((pane): pane is RightDockPane => pane !== null)
    : [];
  const persistedActivePaneId =
    typeof candidate.activePaneId === "string" ? candidate.activePaneId : null;
  const keptSingletonPaneIdByKind = new Map<RightDockPaneKind, string>();
  for (const pane of sanitizedPanes) {
    if (
      isSingletonPaneKind(pane.kind) &&
      (pane.id === persistedActivePaneId || !keptSingletonPaneIdByKind.has(pane.kind))
    ) {
      keptSingletonPaneIdByKind.set(pane.kind, pane.id);
    }
  }
  const panes = sanitizedPanes.filter(
    (pane) =>
      !isSingletonPaneKind(pane.kind) || keptSingletonPaneIdByKind.get(pane.kind) === pane.id,
  );
  const activePaneId =
    persistedActivePaneId && panes.some((pane) => pane.id === persistedActivePaneId)
      ? persistedActivePaneId
      : (panes[0]?.id ?? null);
  return {
    open: candidate.open === true,
    panes,
    activePaneId,
  };
}

export function sanitizeRightDockStateByThreadId(
  value: unknown,
): Record<string, RightDockThreadState> {
  return sanitizeStringKeyedRecord(value, (raw) =>
    raw === undefined ? null : sanitizeRightDockThreadState(raw),
  );
}

export interface OpenPaneInput {
  paneId: string;
  kind: RightDockPaneKind;
  threadId?: ThreadId | null;
  diffTurnId?: TurnId | null;
  diffFilePath?: string | null;
  filePath?: string | null;
  pullRequestProjectId?: ProjectId | null;
  pullRequestRepository?: string | null;
  pullRequestNumber?: number | null;
  pullRequestInitialTab?: PullRequestInitialTab | null;
  artifactId?: string | null;
  swarmId?: string | null;
  canvasWorkId?: string | null;
  canvasPageId?: string | null;
}

function createPane(input: OpenPaneInput): RightDockPane {
  return {
    id: input.paneId,
    kind: input.kind,
    threadId: input.threadId ?? null,
    diffTurnId: input.diffTurnId ?? null,
    diffFilePath: input.diffFilePath ?? null,
    filePath: input.filePath ?? null,
    pullRequestProjectId: input.pullRequestProjectId ?? null,
    pullRequestRepository: input.pullRequestRepository ?? null,
    pullRequestNumber: input.pullRequestNumber ?? null,
    pullRequestInitialTab: input.pullRequestInitialTab ?? null,
    ...(input.kind === "artifact" ? { artifactId: input.artifactId ?? null } : {}),
    ...(input.kind === "swarm" ? { swarmId: input.swarmId ?? null } : {}),
    canvasWorkId: input.canvasWorkId ?? null,
    canvasPageId: input.canvasPageId ?? null,
  };
}

function singletonPaneReopenPatch(input: OpenPaneInput): Partial<RightDockPane> | null {
  if (input.kind === "sidechat" && input.threadId !== undefined) {
    return { threadId: input.threadId ?? null };
  }
  if (input.kind === "artifact" && input.artifactId !== undefined) {
    return { artifactId: input.artifactId };
  }
  if (input.kind === "swarm" && input.swarmId !== undefined) {
    return { swarmId: input.swarmId };
  }
  if (input.kind === "canvas" && input.canvasWorkId !== undefined) {
    return { canvasWorkId: input.canvasWorkId ?? null, canvasPageId: input.canvasPageId ?? null };
  }
  if (
    input.kind === "diff" &&
    (input.diffTurnId !== undefined || input.diffFilePath !== undefined)
  ) {
    return { diffTurnId: input.diffTurnId ?? null, diffFilePath: input.diffFilePath ?? null };
  }
  if (
    input.kind === "pullRequest" &&
    (input.pullRequestProjectId !== undefined ||
      input.pullRequestRepository !== undefined ||
      input.pullRequestNumber !== undefined ||
      input.pullRequestInitialTab !== undefined)
  ) {
    return {
      pullRequestProjectId: input.pullRequestProjectId ?? null,
      pullRequestRepository: input.pullRequestRepository ?? null,
      pullRequestNumber: input.pullRequestNumber ?? null,
      pullRequestInitialTab: input.pullRequestInitialTab ?? null,
    };
  }
  return null;
}

function findMatchingMultiInstancePane(
  state: RightDockThreadState,
  input: OpenPaneInput,
): RightDockPane | undefined {
  if (input.kind === "file") {
    const filePath = input.filePath ?? null;
    return state.panes.find((pane) => pane.kind === "file" && pane.filePath === filePath);
  }
  return undefined;
}

function findSingletonPane(
  state: RightDockThreadState,
  kind: RightDockPaneKind,
): RightDockPane | undefined {
  return state.panes.find((pane) => pane.kind === kind);
}

export function openPaneInState(
  state: RightDockThreadState,
  input: OpenPaneInput,
): RightDockThreadState {
  if (isSingletonPaneKind(input.kind)) {
    const existing = findSingletonPane(state, input.kind);
    if (existing) {
      const patch = singletonPaneReopenPatch(input);
      const nextPanes = patch
        ? state.panes.map((pane) => (pane.id === existing.id ? { ...pane, ...patch } : pane))
        : state.panes;
      return { open: true, panes: nextPanes, activePaneId: existing.id };
    }
  } else {
    const existing = findMatchingMultiInstancePane(state, input);
    if (existing) {
      return { open: true, panes: state.panes, activePaneId: existing.id };
    }
  }

  const pane = createPane(input);
  return {
    open: true,
    panes: [...state.panes, pane],
    activePaneId: pane.id,
  };
}

function resolveActiveAfterRemoval(
  panes: RightDockPane[],
  removedIndex: number,
  previousActiveId: string | null,
  removedId: string,
): string | null {
  if (previousActiveId !== removedId) {
    return previousActiveId;
  }
  return resolveTabAfterClose(panes, removedIndex)?.id ?? null;
}

export function removePaneFromState(
  state: RightDockThreadState,
  paneId: string,
): RightDockThreadState {
  const removedIndex = state.panes.findIndex((pane) => pane.id === paneId);
  if (removedIndex === -1) {
    return state;
  }
  const nextPanes = state.panes.filter((pane) => pane.id !== paneId);
  const nextActiveId = resolveActiveAfterRemoval(
    nextPanes,
    removedIndex,
    state.activePaneId,
    paneId,
  );
  return {
    open: state.open,
    panes: nextPanes,
    activePaneId: nextActiveId,
  };
}

export function closePaneInState(
  state: RightDockThreadState,
  paneId: string,
): RightDockThreadState {
  const next = removePaneFromState(state, paneId);
  return next !== state && next.panes.length === 0 ? createDefaultRightDockState() : next;
}

/** Mask saved sites when unavailable. Preserve the open state so the user can
 * still toggle an empty dock and launch a different tool. */
export function withoutUnavailableSites(
  state: RightDockThreadState,
  enabled: readonly PinnedSiteId[],
): RightDockThreadState {
  return state.panes.reduce(
    (current, pane) =>
      isPinnedSiteId(pane.kind) && !enabled.includes(pane.kind)
        ? removePaneFromState(current, pane.id)
        : current,
    state,
  );
}

export function movePaneInState(
  state: RightDockThreadState,
  paneId: string,
  overPaneId: string,
): RightDockThreadState {
  const fromIndex = state.panes.findIndex((pane) => pane.id === paneId);
  const toIndex = state.panes.findIndex((pane) => pane.id === overPaneId);
  return fromIndex < 0 || toIndex < 0 || fromIndex === toIndex
    ? state
    : { ...state, panes: arrayMove(state.panes, fromIndex, toIndex) };
}

export function setActivePaneInState(
  state: RightDockThreadState,
  paneId: string,
): RightDockThreadState {
  if (!state.panes.some((pane) => pane.id === paneId)) {
    return state;
  }
  return { ...state, open: true, activePaneId: paneId };
}

export function setDockOpenInState(
  state: RightDockThreadState,
  open: boolean,
): RightDockThreadState {
  if (state.open === open) {
    return state;
  }
  return { ...state, open };
}

export function updatePaneInState(
  state: RightDockThreadState,
  paneId: string,
  patch: Partial<
    Pick<
      RightDockPane,
      | "diffTurnId"
      | "diffFilePath"
      | "filePath"
      | "threadId"
      | "pullRequestProjectId"
      | "pullRequestRepository"
      | "pullRequestNumber"
      | "pullRequestInitialTab"
    >
  >,
): RightDockThreadState {
  let changed = false;
  const nextPanes = state.panes.map((pane) => {
    if (pane.id !== paneId) {
      return pane;
    }
    const nextPane = { ...pane, ...patch };
    if (
      nextPane.diffTurnId !== pane.diffTurnId ||
      nextPane.diffFilePath !== pane.diffFilePath ||
      nextPane.filePath !== pane.filePath ||
      nextPane.threadId !== pane.threadId ||
      nextPane.pullRequestProjectId !== pane.pullRequestProjectId ||
      nextPane.pullRequestRepository !== pane.pullRequestRepository ||
      nextPane.pullRequestNumber !== pane.pullRequestNumber ||
      nextPane.pullRequestInitialTab !== pane.pullRequestInitialTab
    ) {
      changed = true;
      return nextPane;
    }
    return pane;
  });
  return changed ? { ...state, panes: nextPanes } : state;
}

export function setSidechatPaneThreadInState(
  state: RightDockThreadState,
  input: { paneId: string; threadId: ThreadId | null },
): RightDockThreadState {
  const existing = findSingletonPane(state, "sidechat");
  if (input.threadId === null) {
    return existing ? removePaneFromState(state, existing.id) : state;
  }
  if (existing) {
    return updatePaneInState(state, existing.id, { threadId: input.threadId });
  }
  const pane = createPane({ paneId: input.paneId, kind: "sidechat", threadId: input.threadId });
  return { open: state.open, panes: [...state.panes, pane], activePaneId: pane.id };
}

export function toggleSingletonPaneInState(
  state: RightDockThreadState,
  input: OpenPaneInput,
): RightDockThreadState {
  const existing = findSingletonPane(state, input.kind);
  if (existing && state.open && state.activePaneId === existing.id) {
    return { ...state, open: false };
  }
  return openPaneInState(state, input);
}

export function toggleTerminalPaneInState(
  state: RightDockThreadState,
  input: { paneId: string },
): RightDockThreadState {
  if (resolveActivePane(state)?.kind === "terminal") {
    return { ...state, open: false };
  }
  const active = state.panes.find((pane) => pane.id === state.activePaneId);
  const existing =
    active?.kind === "terminal" ? active : state.panes.findLast((pane) => pane.kind === "terminal");
  if (existing) {
    return { ...state, open: true, activePaneId: existing.id };
  }
  return openPaneInState(state, { paneId: input.paneId, kind: "terminal" });
}

export function resolveActivePane(state: RightDockThreadState): RightDockPane | null {
  if (!state.open || state.activePaneId === null) {
    return null;
  }
  return state.panes.find((pane) => pane.id === state.activePaneId) ?? null;
}

export function findMissingSidechatPaneIds(
  state: RightDockThreadState,
  existingThreadIds: ReadonlySet<ThreadId>,
): readonly string[] {
  return state.panes.flatMap((pane) =>
    pane.kind === "sidechat" && pane.threadId && !existingThreadIds.has(pane.threadId)
      ? [pane.id]
      : [],
  );
}

export function resolveVisibleDockSidechatThreadIds(input: {
  dockRendered: boolean;
  dockStateByThreadId: Record<string, RightDockThreadState | undefined>;
  hostThreadIds: readonly RightDockHostId[];
}): ThreadId[] {
  if (!input.dockRendered) {
    return [];
  }

  const sidechatThreadIds: ThreadId[] = [];
  const seenThreadIds = new Set<string>(input.hostThreadIds);
  for (const hostThreadId of input.hostThreadIds) {
    const dockState = input.dockStateByThreadId[hostThreadId];
    if (!dockState) {
      continue;
    }
    const activePane = resolveActivePane(dockState);
    if (
      activePane?.kind === "sidechat" &&
      activePane.threadId &&
      !seenThreadIds.has(activePane.threadId)
    ) {
      seenThreadIds.add(activePane.threadId);
      sidechatThreadIds.push(activePane.threadId);
    }
  }
  return sidechatThreadIds;
}
