import type { ProjectId, ProviderKind } from "@synara/contracts";

import { compareProvidersByOrder, isProviderKind } from "~/providerOrdering";

import { mateEditorIssue, type MateEditorForm, type MateEditorIssue } from "./mateEditor.logic";

interface ProviderStatusLike {
  readonly provider: string;
  readonly driver?: string | undefined;
  readonly available: boolean;
}

const kindOf = (status: ProviderStatusLike) => status.driver ?? status.provider;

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

export function newMateSteps(chooseComputer: boolean): readonly NewMateStep[] {
  return chooseComputer ? ["computer", "mate"] : ["mate"];
}

export function newMateStepIssue(step: NewMateStep, form: MateEditorForm): MateEditorIssue | null {
  return step === "computer" ? null : mateEditorIssue(form);
}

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

export function projectsSummary<Project extends { readonly id: string }>(
  form: Pick<MateEditorForm, "scopeMode" | "projectIds">,
  projects: readonly Project[],
): { readonly all: true } | { readonly all: false; readonly chosen: readonly Project[] } {
  if (form.scopeMode === "all") return { all: true };
  const ids = new Set<string>(form.projectIds);
  return { all: false, chosen: projects.filter((project) => ids.has(project.id)) };
}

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

export function chooseAllProjects(): Pick<MateEditorForm, "scopeMode" | "projectIds"> {
  return { scopeMode: "all", projectIds: [] };
}
