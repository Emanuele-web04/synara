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

/** Metadata and bounded owner actions cross this boundary; RPC clients and stores stay with their host. */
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
    /** Ephemeral Done/Undo state from this thread's owning runtime. */
    readonly settledOverride?: boolean;
  })[];
  readonly automations?: readonly {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly detail: string;
    readonly unread: boolean;
  }[];
  /** SynMate's mates on this computer (Beta); absent where SynMate is off or not loaded yet. */
  readonly mates?: readonly WorkspaceMateSummary[];
  /** Inbox chat recaps on this computer (Beta); absent where they are off or not loaded yet. */
  readonly chatRecaps?: WorkspaceChatRecapsSummary;
  readonly path: string;
  readonly activeProjectId?: string;
  readonly state: WsTransportState;
  readonly remoteThreadHandoff?: boolean;
}

/** A mate as another computer's Mates sidebar lists it: who it is and where it stands. */
export interface WorkspaceMateSummary extends Pick<
  Mate,
  "id" | "kind" | "name" | "role" | "mascot" | "pinned" | "threadId" | "status"
> {
  readonly unread: boolean;
  /** Its last words, one line; null when this computer has not loaded its chat. */
  readonly preview: string | null;
  /** When it last did something; null when unknown, absent from a computer that does not say. */
  readonly activityAt?: string | null;
}

/** This computer's newest chat recaps, as another computer's Inbox chat shows them. */
export interface WorkspaceChatRecapsSummary {
  readonly recaps: readonly ChatRecap[];
  readonly unreadCount: number;
}

export interface WorkspaceChatRecapActions {
  /** Each rejects when the computer is gone. */
  markRead(threadIds: readonly ThreadId[]): Promise<void>;
  markAllRead(): Promise<void>;
  /** Sends the user's reply into a chat on this computer (replyToChat). */
  reply(threadId: ThreadId, text: string): Promise<void>;
}

export interface WorkspaceNavigation {
  readonly sidebar?: WorkspaceSidebarActions;
  readonly handoffDestination?: HandoffDestinationDiscovery;
  /** Inbox chat-recap actions on this computer (Beta); absent where they are off. */
  readonly chatRecaps?: WorkspaceChatRecapActions;
  /** SynMate's mate actions on this computer (Beta); absent where SynMate is off. */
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
  /** Present only when this host advertises GitHub provisioning. Credentials stay on that host. */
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

/** Sidebar operations execute through the existing controller in the owning frame. */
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

/** A toast a mate action on another computer asks the controlling window to show. */
export interface WorkspaceMateNotice {
  readonly type: "success" | "error";
  readonly title: string;
  readonly description?: string;
}

/** A mate's menu actions, run by the computer the mate is on. Edit and Remove show their sheet
 * and confirmation on that computer's Mates page: open it there first. */
export interface WorkspaceMateActions {
  /** Each resolves with what to tell the user (shown by the asking window, not this hidden
   * frame); a computer that is gone or a mate that is no longer there rejects. */
  setPinned(mateId: string, pinned: boolean): Promise<readonly WorkspaceMateNotice[]>;
  setUnread(mateId: string, unread: boolean): Promise<readonly WorkspaceMateNotice[]>;
  stop(mateId: string): Promise<readonly WorkspaceMateNotice[]>;
  edit(mateId: string): void;
  remove(mateId: string): void;
}

/** The controlling sidebar resolves the chord with the focused frame's terminal scope. */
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
    /** Typed transfers execute in the captured controller; no native API reaches the child. */
    readonly requestResource?: WorkspaceResourceRequester;
    readonly presentation?: {
      /** Display-only window backing; never grants controller-native operations. */
      readWindowTranslucency?(): DesktopWindowTranslucency | null;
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
    /** Redial one connected computer through the controller and retry its workspace. */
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

/** A frame is an execution instance, not a selectable global execution pointer. */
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
