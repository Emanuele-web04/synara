import type {
  OrchestrationProjectShell,
  ProviderPrewarmDraft,
  ProviderSessionStartInput,
  ServerSettings,
  ThreadId,
} from "@synara/contracts";
import { projectFoldersSessionIssue } from "@synara/shared/projectFolders";
import {
  mergeProviderStartOptions,
  providerStartOptionsFromInstance,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { providerStartOptionsFromServerSettings } from "@synara/shared/serverSettings";

import { resolveThreadWorkspaceCwd } from "../checkpointing/Utils.ts";

export function draftSessionStartInput(input: {
  readonly threadId: ThreadId;
  readonly draft: ProviderPrewarmDraft;
  readonly settings: ServerSettings;
  readonly project: OrchestrationProjectShell | undefined;
}): ProviderSessionStartInput | undefined {
  const { draft, project, settings, threadId } = input;
  if (!project) return undefined;
  const instanceId = draft.modelSelection.instanceId ?? draft.modelSelection.provider;
  const instance = resolveProviderInstance(settings, { instanceId });
  if (!instance?.enabled) return undefined;
  const provider = instance.driver;
  const additionalDirectories = project.additionalFolders ?? [];
  if (additionalDirectories.length > 0 && projectFoldersSessionIssue({ provider }) !== null) {
    return undefined;
  }
  const cwd = resolveThreadWorkspaceCwd({
    thread: { projectId: project.id, envMode: "local", worktreePath: null },
    projects: [project],
  });
  return {
    threadId,
    provider,
    providerInstanceId: instanceId,
    ...(cwd ? { cwd } : {}),
    ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
    modelSelection:
      provider !== draft.modelSelection.provider
        ? ({
            provider,
            instanceId: instance.instanceId,
            model: draft.modelSelection.model,
          } as ProviderSessionStartInput["modelSelection"])
        : ({
            ...draft.modelSelection,
            provider,
            instanceId: instance.instanceId,
          } as ProviderSessionStartInput["modelSelection"]),
    providerOptions: mergeProviderStartOptions(
      providerStartOptionsFromServerSettings(settings),
      providerStartOptionsFromInstance(instance),
    ),
    enableComputerControl: false,
    runtimeMode: draft.runtimeMode,
  };
}
