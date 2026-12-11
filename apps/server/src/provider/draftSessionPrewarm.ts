// FILE: draftSessionPrewarm.ts
// Purpose: Derives the provider start a local draft's first turn would make, so that
//          runtime can be launched while the person is still typing.
// Layer: Server provider runtime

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

/**
 * The start input a first turn builds for a brand-new chat that runs in its
 * project folder. It is derived only from server state (settings and the
 * project); the client names the project, model and runtime mode, never a
 * path or provider options. Returns undefined when a first turn would be
 * refused or cannot be predicted, in which case nothing is prewarmed.
 *
 * This is a prediction, not an authority: the adapter adopts the prewarmed
 * runtime only when the turn's real start input is identical to it.
 */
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
    // An ordinary first turn leaves the computer tools off.
    enableComputerControl: false,
    runtimeMode: draft.runtimeMode,
  };
}
