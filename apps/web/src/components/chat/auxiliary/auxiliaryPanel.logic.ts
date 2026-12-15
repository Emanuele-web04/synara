export type ChatAuxiliarySurface = "environment" | "project" | "library";

export function resolveProjectPanelEnabled(input: {
  readonly environmentEnabled: boolean;
  readonly isGroupContainer: boolean;
}): boolean {
  return input.environmentEnabled && input.isGroupContainer;
}

export interface AuxiliarySurfaceChoice {
  readonly projectId: string | null;
  readonly surface: ChatAuxiliarySurface | null;
}

export function resolveAuxiliarySurface(input: {
  readonly choice: AuxiliarySurfaceChoice | null;
  readonly projectId: string | null;
  readonly projectPanelEnabled: boolean;
  readonly environmentPanelVisible: boolean;
  readonly groupPanelClosed: boolean;
}): ChatAuxiliarySurface | null {
  const choice = input.choice;
  if (choice !== null && choice.projectId === input.projectId) {
    if (choice.surface === "project" || choice.surface === "library") {
      return input.projectPanelEnabled ? choice.surface : null;
    }
    return choice.surface === "environment" && input.environmentPanelVisible ? "environment" : null;
  }
  if (input.projectPanelEnabled && !input.groupPanelClosed) {
    return "project";
  }
  return input.environmentPanelVisible ? "environment" : null;
}
