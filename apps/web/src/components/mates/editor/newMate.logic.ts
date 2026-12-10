// FILE: newMate.logic.ts
// Purpose: Pure rules of the New mate steps: which steps show (Computer only when there is more
//          than one computer), what keeps a step's Continue or Create disabled, the projects
//          row's value, and how picking a project changes where the mate starts.
// Layer: Web domain logic (no React, no I/O)
// Exports: NewMateStep, newMateSteps, newMateStepIssue, projectsSummary, toggleMateProject,
//          chooseAllProjects, newMateEngineProvider, availableMateProviders

import type { ProjectId, ProviderKind } from "@synara/contracts";

import { compareProvidersByOrder, isProviderKind } from "~/providerOrdering";

import { mateEditorIssue, type MateEditorForm, type MateEditorIssue } from "./mateEditor.logic";

/** A provider's status, as the provider status hooks report it. */
interface ProviderStatusLike {
  readonly provider: string;
  readonly driver?: string | undefined;
  readonly available: boolean;
}

/** The provider kind a status is for (an instance's driver, else its provider). */
const kindOf = (status: ProviderStatusLike) => status.driver ?? status.provider;

/**
 * The providers a mate can run on: available on this Synara and not hidden, in the user's order.
 * `include` joins the list whatever its status (the engine a mate already runs on).
 */
export function availableMateProviders(input: {
  readonly statuses: ReadonlyArray<ProviderStatusLike>;
  readonly hiddenProviders: ReadonlyArray<string>;
  readonly providerOrder: ReadonlyArray<ProviderKind>;
  readonly include?: ProviderKind | undefined;
}): ProviderKind[] {
  const hidden = new Set(input.hiddenProviders);
  const available = new Set<ProviderKind>();
  for (const status of input.statuses) {
    const kind = kindOf(status);
    if (!isProviderKind(kind) || hidden.has(kind) || !status.available) continue;
    available.add(kind);
  }
  if (input.include !== undefined) available.add(input.include);
  return [...available].toSorted((left, right) =>
    compareProvidersByOrder(input.providerOrder, left, right),
  );
}

/**
 * The provider a new mate starts on. The preferred one (the new-chat default) stays while this
 * Synara can run it, or while its status is not known yet. Otherwise it is the first provider in
 * the user's order that is available, not hidden, and has a default model, so Create never
 * defaults to an engine the server refuses. With none, the preferred one stays.
 */
export function newMateEngineProvider(input: {
  readonly preferred: ProviderKind;
  readonly statuses: ReadonlyArray<ProviderStatusLike>;
  readonly hiddenProviders: ReadonlyArray<string>;
  readonly providerOrder: ReadonlyArray<ProviderKind>;
  readonly hasDefaultModel: (provider: ProviderKind) => boolean;
}): ProviderKind {
  const hidden = new Set(input.hiddenProviders);
  const preferred = input.statuses.filter((status) => kindOf(status) === input.preferred);
  if (
    preferred.length === 0 ||
    (!hidden.has(input.preferred) && preferred.some((status) => status.available))
  ) {
    return input.preferred;
  }
  return availableMateProviders(input).find(input.hasDefaultModel) ?? input.preferred;
}

export type NewMateStep = "computer" | "mate" | "start";

/** Computer, Mate, Where it starts; without Computer when there is only this one. */
export function newMateSteps(chooseComputer: boolean): readonly NewMateStep[] {
  return chooseComputer ? ["computer", "mate", "start"] : ["mate", "start"];
}

/** The Mate step needs a name; the last step needs everything a create needs. */
export function newMateStepIssue(step: NewMateStep, form: MateEditorForm): MateEditorIssue | null {
  if (step === "computer") return null;
  const issue = mateEditorIssue(form);
  return step === "mate" && issue !== "name-required" ? null : issue;
}

/** The projects row: every project, or the chosen ones in the list's order. */
export function projectsSummary<Project extends { readonly id: string }>(
  form: Pick<MateEditorForm, "scopeMode" | "projectIds">,
  projects: readonly Project[],
): { readonly all: true } | { readonly all: false; readonly chosen: readonly Project[] } {
  if (form.scopeMode === "all") return { all: true };
  const ids = new Set<string>(form.projectIds);
  return { all: false, chosen: projects.filter((project) => ids.has(project.id)) };
}

/** Picking a project while the mate starts in every project starts it in that one only. */
export function toggleMateProject(
  form: Pick<MateEditorForm, "scopeMode" | "projectIds">,
  projectId: ProjectId,
): Pick<MateEditorForm, "scopeMode" | "projectIds"> {
  if (form.scopeMode === "all") return { scopeMode: "chosen", projectIds: [projectId] };
  return {
    scopeMode: "chosen",
    projectIds: form.projectIds.includes(projectId)
      ? form.projectIds.filter((id) => id !== projectId)
      : [...form.projectIds, projectId],
  };
}

/** "All projects" clears the chosen ones: picking a project afterwards starts in that one. */
export function chooseAllProjects(): Pick<MateEditorForm, "scopeMode" | "projectIds"> {
  return { scopeMode: "all", projectIds: [] };
}
