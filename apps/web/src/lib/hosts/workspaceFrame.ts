import type { WorkspaceAutomationDraft } from "./automationWorkspace";
import type {
  Mate,
  ChatRecap,
  DesktopCustomTitleBarState,
  DesktopWindowTranslucency,
  ExecutionEnvironmentDescriptor,
  FilesystemBrowseInput,
  FilesystemBrowseResult,
  FilesystemCreateFolderInput,
  GitHubProjectProvisionInput,
  GitHubProjectProvisionProgressEvent,
  ProjectId,
  ResolvedKeybindingsConfig,
  ThreadId,
} from "@synara/contracts";
import type { ShortcutMatchContext } from "../../keybindings";
import type { WorkspaceSession } from "./workspaceSessions";
import type { ActiveHost } from "./activeHost";
import type { WorkspaceResourceRequester } from "./workspaceResources";
import type { ThreadStatusPill } from "../../components/Sidebar.logic";
import type { Project, SidebarThreadSummary } from "../../types";
import type { SidebarContextProps } from "../../components/ui/sidebar";
import type { WsTransportState } from "../../wsTransportEvents";
import type { HandoffDestinationDiscovery } from "./remoteThreadHandoff";

export interface WorkspaceSummary {
  readonly projects: readonly (Pick<
    Project,
    "id" | "kind" | "name" | "cwd" | "appearance" | "createdAt" | "updatedAt" | "isPinned"
  > & {
    readonly section: "projects" | "chats" | "studio";
    readonly hasThreads?: boolean;
    readonly defaultModelSelection?: Project["defaultModelSelection"];
  })[];
  readonly threads: readonly (SidebarThreadSummary & {
    readonly status: ThreadStatusPill | null;
    readonly terminalEntryPoint?: boolean;
    readonly settledOverride?: boolean;
  })[];
  readonly automations?: readonly {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly detail: string;
    readonly unread: boolean;
  }[];
  readonly mates?: readonly WorkspaceMateSummary[];
  readonly chatRecaps?: WorkspaceChatRecapsSummary;
  readonly path: string;
  readonly activeProjectId?: string;
  readonly state: WsTransportState;
  readonly remoteThreadHandoff?: boolean;
}

export interface WorkspaceMateSummary extends Pick<
  Mate,
  "id" | "kind" | "name" | "role" | "mascot" | "pinned" | "threadId" | "status"
> {
  readonly unread: boolean;
  readonly preview: string | null;
  /** When it last did something; null when unknown, absent from a computer that does not say. */
  readonly activityAt?: string | null;
}

export interface WorkspaceChatRecapsSummary {
  readonly recaps: readonly ChatRecap[];
  readonly unreadCount: number;
}

export interface WorkspaceChatRecapActions {
  markRead(threadIds: readonly ThreadId[]): Promise<void>;
  markAllRead(): Promise<void>;
  reply(threadId: ThreadId, text: string): Promise<void>;
}

export interface WorkspaceNavigation {
  readonly sidebar?: WorkspaceSidebarActions;
  readonly handoffDestination?: HandoffDestinationDiscovery;
  readonly chatRecaps?: WorkspaceChatRecapActions;
  readonly mates?: WorkspaceMateActions;
  prepareAutomation?(draft?: WorkspaceAutomationDraft): string;
  navigate(path: string): void;
  newChat(projectId?: string): Promise<string>;
  createChat(command: WorkspaceChatCreationCommand): Promise<void>;
  openTerminal(): void;
  createFolder?(input: FilesystemCreateFolderInput): Promise<string>;
  browseFolders(input: FilesystemBrowseInput): Promise<FilesystemBrowseResult>;
  createProject(input: {
    name: string;
    workspaceRoot: string;
    additionalFolders?: ReadonlyArray<string>;
    createIfMissing: boolean;
  }): Promise<{ projectId: ProjectId; path: string }>;
  cloneGitHubProject?(
    input: Pick<
      GitHubProjectProvisionInput,
      "operationId" | "repository" | "destinationParent" | "directoryName"
    >,
    options: {
      signal: AbortSignal;
      onProgress: (event: GitHubProjectProvisionProgressEvent) => void;
    },
  ): Promise<{ projectId: ProjectId; path: string; created: boolean }>;
  openProject(
    projectId: string,
    options?: { signal: AbortSignal; deferNavigation?: boolean },
  ): Promise<string>;
  recover(): void | (() => void);
}

export type WorkspaceChatCreationCommand =
  | "chat.new"
  | "chat.newLatestProject"
  | "chat.newChat"
  | "chat.newLocal"
  | "chat.newTerminal"
  | "chat.newClaude"
  | "chat.newCodex"
  | "chat.newCursor";

export interface WorkspaceSidebarActions {
  renameThread(threadId: ThreadId, title: string): Promise<void>;
  setThreadPinned(threadId: ThreadId, isPinned: boolean): Promise<void>;
  setThreadSettled(threadId: ThreadId, isSettled: boolean): Promise<boolean>;
  returnSnoozedThread(threadId: ThreadId): Promise<void>;
  archiveThread(threadId: ThreadId, isAvailable?: () => boolean): Promise<void>;
  renameProject(projectId: ProjectId, name: string): Promise<void> | void;
  setProjectPinned(projectId: ProjectId, isPinned: boolean): Promise<void>;
  removeEmptyProject?(projectId: ProjectId): Promise<void>;
}

export interface WorkspaceMateNotice {
  readonly type: "success" | "error";
  readonly title: string;
  readonly description?: string;
}

export interface WorkspaceMateActions {
  setPinned(mateId: string, pinned: boolean): Promise<readonly WorkspaceMateNotice[]>;
  setUnread(mateId: string, unread: boolean): Promise<readonly WorkspaceMateNotice[]>;
  stop(mateId: string): Promise<readonly WorkspaceMateNotice[]>;
  edit(mateId: string): void;
  remove(mateId: string): void;
}

export interface WorkspaceSidebarKeyboardEvent extends KeyboardEvent {
  readonly workspaceShortcutContext?: ShortcutMatchContext;
}

export interface WorkspaceConnectionRecovery {
  resume(options?: { readonly automatic?: boolean }): void;
  dispose(): void;
}

export interface WorkspaceFrameBinding {
  readonly host: ActiveHost;
  registerConnectionRecovery?(recovery: WorkspaceConnectionRecovery): () => void;
  readonly controller: {
    readonly desktop?: boolean;
    readonly requestResource?: WorkspaceResourceRequester;
    readonly presentation?: {
      readWindowTranslucency?(): DesktopWindowTranslucency | null;
      readSystemLanguages?(): readonly string[] | undefined;
      readZoomFactor(): number;
      subscribeZoomFactor(listener: (zoomFactor: number) => void): () => void;
      readCustomTitleBarState(): Promise<DesktopCustomTitleBarState> | undefined;
    };
    readonly keybindings?: {
      read(): ResolvedKeybindingsConfig | undefined;
      subscribe(listener: () => void): () => void;
    };
    readonly environment: ExecutionEnvironmentDescriptor;
    readonly sidebar: {
      read(): SidebarContextProps;
      subscribe(listener: () => void): () => void;
    };
    sessions(): readonly WorkspaceSession[];
    subscribe(listener: () => void): () => void;
    newChat(): Promise<string>;
    reconnect?(environmentId: string): Promise<void>;
    createProject(): void;
    prepareAutomation?(draft?: WorkspaceAutomationDraft): string;
    navigate(path: string): void;
    sidebarKeydown(
      event: KeyboardEvent,
      context: ShortcutMatchContext,
      modelPickerActive: boolean,
    ): boolean;
    sidebarKeyup(event: KeyboardEvent, context: ShortcutMatchContext): void;
  };
  /** Captured in memory, never placed in the frame URL, DOM attributes, or persistence. */
  readonly controllerWsUrl: string;
  publish(summary: WorkspaceSummary): void;
  ready(navigation: WorkspaceNavigation | null): void;
  fail(message: string): void;
  close(): void;
}

export interface WorkspaceFrameElement extends HTMLIFrameElement {
  synaraWorkspace?: WorkspaceFrameBinding;
}

export function readWorkspaceFrame(): WorkspaceFrameBinding | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return (window.frameElement as WorkspaceFrameElement | null)?.synaraWorkspace;
  } catch {
    return undefined;
  }
}

export function isWorkspacePath(path: string): boolean {
  return path.startsWith("/") && !path.startsWith("//") && !path.includes("\\");
}

export function workspaceRoute(environmentId: string, path = "/"): string {
  if (!isWorkspacePath(path)) throw new Error("Invalid workspace route");
  return `/remote?${new URLSearchParams({ environment: environmentId, path })}`;
}

export const OPEN_CREATE_PROJECT_EVENT = "synara:open-create-project";
export function requestCreateProjectDialog(): void {
  const frame = readWorkspaceFrame();
  if (frame) frame.controller.createProject();
  else window.dispatchEvent(new Event(OPEN_CREATE_PROJECT_EVENT));
}
