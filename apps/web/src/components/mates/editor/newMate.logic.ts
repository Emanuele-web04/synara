// FILE: newMate.logic.ts
// Purpose: Pure rules of New mate: which steps show (Computer only when there is more than one
//          computer), what a step's Continue or Create still needs, how a preset fills only the
//          fields the user has not changed, the projects row's value, and how picking a project
//          changes where the mate starts.
// Layer: Web domain logic (no React, no I/O)
// Exports: NewMateStep, newMateSteps, newMateStepIssue, MateIdentity, mateIdentity,
//          fillMateIdentity, projectsSummary, toggleMateProject, chooseAllProjects,
//          newMateEngineProvider, availableMateProviders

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

export type NewMateStep = "computer" | "mate";

/** Computer, then the mate itself; only the mate when there is just this computer. */
export function newMateSteps(chooseComputer: boolean): readonly NewMateStep[] {
  return chooseComputer ? ["computer", "mate"] : ["mate"];
}

/** The Computer step always goes on; the mate step needs everything a create needs. */
export function newMateStepIssue(step: NewMateStep, form: MateEditorForm): MateEditorIssue | null {
  return step === "computer" ? null : mateEditorIssue(form);
}

/** What a preset fills: who the mate is. Projects, engine and new work are never a preset's. */
export type MateIdentity = Pick<MateEditorForm, "name" | "role" | "mascot" | "instructions">;

export function mateIdentity(source: MateIdentity): MateIdentity {
  return {
    name: source.name,
    role: source.role,
    mascot: source.mascot,
    instructions: source.instructions,
  };
}

const sameIdentityValue = (left: MateIdentity, right: MateIdentity, key: keyof MateIdentity) =>
  key === "mascot"
    ? left.mascot.shape === right.mascot.shape && left.mascot.color === right.mascot.color
    : left[key] === right[key];

/**
 * Fills the form from a preset (or back to blank) without losing what the user changed.
 * `filled` is what the blank form or the last preset put in each field: a field still equal to
 * it takes `next`'s value, a field the user changed keeps theirs. Returns the form and what is
 * filled now, for the next pick.
 */
export function fillMateIdentity<Form extends MateIdentity>(
  form: Form,
  filled: MateIdentity,
  next: MateIdentity,
): { readonly form: Form; readonly filled: MateIdentity } {
  const changed = (key: keyof MateIdentity) => !sameIdentityValue(form, filled, key);
  const pick = <Key extends keyof MateIdentity>(key: Key, kept: MateIdentity): MateIdentity[Key] =>
    changed(key) ? kept[key] : next[key];
  const fill = (kept: MateIdentity): MateIdentity => ({
    name: pick("name", kept),
    role: pick("role", kept),
    mascot: pick("mascot", kept),
    instructions: pick("instructions", kept),
  });
  return { form: { ...form, ...fill(form) }, filled: fill(filled) };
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
