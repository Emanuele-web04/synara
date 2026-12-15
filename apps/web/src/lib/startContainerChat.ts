import type { ModelSelection, ProjectId, ProviderStartOptions, ThreadId } from "@synara/contracts";
import type { Project } from "../types";
import { useComposerDraftStore } from "../composerDraftStore";
import { isGroupContainerProject } from "./groupProjects";
import type { ServerWorkspacePaths } from "./serverWorkspacePaths";
import type { NewThreadOptions } from "./threadBootstrap";

export type ContainerThreadDefaults = {
  readonly modelSelection?: ModelSelection | undefined;
  readonly providerOptions?: ProviderStartOptions | undefined;
};

export type StartContainerChatResult =
  | { ok: true; threadId: ThreadId | null }
  | { ok: false; error: string };

type StartFreshContainerChat = (options?: { fresh?: boolean }) => Promise<StartContainerChatResult>;

export function startFreshChatForActiveSurface(input: {
  readonly activeProject: Pick<Project, "cwd" | "kind"> | null;
  readonly isGroupsRoute: boolean;
  readonly paths: ServerWorkspacePaths;
  readonly handleNewChat: StartFreshContainerChat;
  readonly handleNewGroupChat: StartFreshContainerChat;
}): Promise<StartContainerChatResult> {
  const isGroup = input.isGroupsRoute || isGroupContainerProject(input.activeProject, input.paths);
  const handler = isGroup ? input.handleNewGroupChat : input.handleNewChat;
  return isGroup ? handler({ fresh: true }) : handler();
}

export async function startContainerChat(input: {
  readonly ensureProjectId: () => Promise<ProjectId | null>;
  readonly handleNewThread: (
    projectId: ProjectId,
    options?: NewThreadOptions,
  ) => Promise<ThreadId | null>;
  readonly fresh?: boolean | undefined;
  readonly forceLocalWorkspace?: boolean | undefined;
  // Resolved before the thread is minted so applying defaults is synchronous, with no window where a fast send picks the wrong model.
  readonly resolveThreadDefaults?: (() => Promise<ContainerThreadDefaults | null>) | undefined;
  readonly applyThreadDefaults?:
    | ((threadId: ThreadId, defaults: ContainerThreadDefaults) => void)
    | undefined;
  readonly errorLabel: string;
}): Promise<StartContainerChatResult> {
  try {
    const projectId = await input.ensureProjectId();
    if (!projectId) {
      return { ok: false, error: input.errorLabel };
    }
    const threadDefaults = input.resolveThreadDefaults ? await input.resolveThreadDefaults() : null;
    const threadOptions: NewThreadOptions | undefined =
      input.fresh === true || input.forceLocalWorkspace === true
        ? {
            ...(input.fresh === true ? { fresh: true } : {}),
            envMode: "local",
            branch: null,
            worktreePath: null,
          }
        : undefined;
    const draftsBeforeCreate = useComposerDraftStore.getState().draftsByThreadId;
    const threadId = await input.handleNewThread(projectId, threadOptions);
    if (threadId && threadDefaults && input.applyThreadDefaults) {
      if (draftsBeforeCreate[threadId] === undefined) {
        input.applyThreadDefaults(threadId, threadDefaults);
      }
    }
    return { ok: true, threadId };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : input.errorLabel,
    };
  }
}
