import type {
  AutomationDefinition,
  Mate,
  MateAutonomy,
  MateMascot,
  MatePinnedSkill,
  MateScope,
  MatesCreateInput,
  MatesUpdateInput,
  ModelSelection,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { MATE_SCOPE_PATHS_MAX } from "@synara/contracts";
import { MATE_CREW, MATE_TEMPLATES, mascotForIndex, type MateTemplate } from "@synara/shared/mates";

import { modelSelectionsEqual } from "~/components/chat/group/groupSettingsDialog.logic";

export const MATE_EDITOR_CREW_TEMPLATE = "crew";

export type MateScopeMode = "all" | "chosen";

export interface MateEditorForm {
  readonly name: string;
  readonly role: string;
  readonly mascot: MateMascot;
  readonly instructions: string;
  readonly scopeMode: MateScopeMode;
  readonly projectIds: readonly ProjectId[];
  readonly paths: readonly string[];
  readonly modelSelection: ModelSelection;
  readonly taskModelSelection: ModelSelection | null;
  readonly autonomy: MateAutonomy;
  readonly pinnedSkills: readonly MatePinnedSkill[];
  readonly pinned: boolean;
}

export function mateEditorFormFromMate(mate: Mate): MateEditorForm {
  return {
    name: mate.name,
    role: mate.role,
    mascot: mate.mascot,
    instructions: mate.instructions,
    scopeMode: mate.scope.projects === "all" ? "all" : "chosen",
    projectIds: mate.scope.projects === "all" ? [] : [...mate.scope.projects],
    paths: [...mate.scope.paths],
    modelSelection: mate.modelSelection,
    taskModelSelection: mate.taskModelSelection ?? null,
    autonomy: mate.autonomy,
    pinnedSkills: mate.pinnedSkills.map((skill) => ({ name: skill.name, path: skill.path })),
    pinned: mate.pinned,
  };
}

export function blankMateEditorForm(input: {
  readonly modelSelection: ModelSelection;
  readonly mascotIndex: number;
}): MateEditorForm {
  return {
    name: "",
    role: "",
    mascot: mascotForIndex(input.mascotIndex),
    instructions: "",
    scopeMode: "all",
    projectIds: [],
    paths: [],
    modelSelection: input.modelSelection,
    taskModelSelection: null,
    autonomy: "auto",
    pinnedSkills: [],
    pinned: false,
  };
}

export function applyMateTemplate(form: MateEditorForm, template: MateTemplate): MateEditorForm {
  return {
    ...form,
    name: template.name,
    role: template.role,
    mascot: template.mascot,
    instructions: template.instructions,
  };
}

const sameName = (left: string, right: string) =>
  left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase();

export function findMateTemplate(name: string | null | undefined): MateTemplate | null {
  if (!name) return null;
  return MATE_TEMPLATES.find((template) => sameName(template.name, name)) ?? null;
}

export function availableMateTemplates(
  mates: readonly Pick<Mate, "name">[],
): readonly MateTemplate[] {
  return MATE_TEMPLATES.filter(
    (template) => !mates.some((mate) => sameName(mate.name, template.name)),
  );
}

export function missingCrewTemplates(
  mates: readonly Pick<Mate, "name">[],
): readonly MateTemplate[] {
  const available = availableMateTemplates(mates);
  return MATE_CREW.flatMap((name) => available.filter((template) => template.name === name));
}

function normalizedPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const path of paths) {
    const trimmed = path.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen].slice(0, MATE_SCOPE_PATHS_MAX);
}

export function mateScopeFromForm(form: MateEditorForm): MateScope {
  return {
    projects: form.scopeMode === "all" ? "all" : [...new Set(form.projectIds)],
    paths: normalizedPaths(form.paths),
  };
}

export type MateEditorIssue = "name-required" | "projects-required";

export function mateEditorIssue(form: MateEditorForm): MateEditorIssue | null {
  if (!form.name.trim()) return "name-required";
  if (form.scopeMode === "chosen" && form.projectIds.length === 0) return "projects-required";
  return null;
}

export function mateCreateInput(form: MateEditorForm, requestId: string): MatesCreateInput {
  const instructions = form.instructions.trim();
  return {
    requestId,
    name: form.name.trim(),
    role: form.role.trim(),
    mascot: form.mascot,
    ...(instructions ? { instructions } : {}),
    scope: mateScopeFromForm(form),
    modelSelection: form.modelSelection,
    ...(form.taskModelSelection ? { taskModelSelection: form.taskModelSelection } : {}),
    autonomy: form.autonomy,
    pinnedSkills: form.pinnedSkills.map((skill) => ({ name: skill.name, path: skill.path })),
    pinned: form.pinned,
  };
}

export function crewCreateInputs(input: {
  readonly mates: readonly Pick<Mate, "name">[];
  readonly modelSelection: ModelSelection;
  readonly requestId: string;
}): MatesCreateInput[] {
  return missingCrewTemplates(input.mates).map((template, index) =>
    mateCreateInput(
      applyMateTemplate(
        blankMateEditorForm({ modelSelection: input.modelSelection, mascotIndex: index }),
        template,
      ),
      `${input.requestId}:${template.name.toLowerCase()}`,
    ),
  );
}

const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

const sameOptionalSelection = (left: ModelSelection | null, right: ModelSelection | null) =>
  left === null || right === null ? left === right : modelSelectionsEqual(left, right);

export function mateUpdateInput(mate: Mate, form: MateEditorForm): MatesUpdateInput | null {
  const main = mate.kind === "main";
  const base = mateEditorFormFromMate(mate);
  const name = form.name.trim();
  const role = form.role.trim();
  const mascot: MateMascot = main
    ? { shape: mate.mascot.shape, color: form.mascot.color }
    : form.mascot;
  const scope = mateScopeFromForm(form);
  const change = {
    ...(!main && name !== mate.name ? { name } : {}),
    ...(!main && role !== mate.role ? { role } : {}),
    ...(!sameJson(mascot, mate.mascot) ? { mascot } : {}),
    ...(form.instructions.trim() !== mate.instructions.trim()
      ? { instructions: form.instructions.trim() }
      : {}),
    ...(!main && !sameJson(scope, mateScopeFromForm(base)) ? { scope } : {}),
    ...(!modelSelectionsEqual(form.modelSelection, mate.modelSelection)
      ? { modelSelection: form.modelSelection }
      : {}),
    ...(!sameOptionalSelection(form.taskModelSelection, base.taskModelSelection)
      ? { taskModelSelection: form.taskModelSelection }
      : {}),
    ...(form.autonomy !== mate.autonomy ? { autonomy: form.autonomy } : {}),
    ...(!sameJson(form.pinnedSkills, base.pinnedSkills)
      ? { pinnedSkills: form.pinnedSkills.map((skill) => ({ ...skill })) }
      : {}),
    ...(!main && form.pinned !== mate.pinned ? { pinned: form.pinned } : {}),
  } satisfies Omit<MatesUpdateInput, "id" | "expectedRevision">;
  if (Object.keys(change).length === 0) return null;
  return { id: mate.id, expectedRevision: mate.revision, ...change };
}

export function rebaseMateEditorForm(
  form: MateEditorForm,
  openedWith: MateEditorForm,
  latest: MateEditorForm,
): MateEditorForm {
  const pick = <Key extends keyof MateEditorForm>(key: Key): MateEditorForm[Key] =>
    sameJson(form[key], openedWith[key]) ? latest[key] : form[key];
  return {
    name: pick("name"),
    role: pick("role"),
    mascot: pick("mascot"),
    instructions: pick("instructions"),
    scopeMode: pick("scopeMode"),
    projectIds: pick("projectIds"),
    paths: pick("paths"),
    modelSelection: pick("modelSelection"),
    taskModelSelection: pick("taskModelSelection"),
    autonomy: pick("autonomy"),
    pinnedSkills: pick("pinnedSkills"),
    pinned: pick("pinned"),
  };
}

export function isMateConflictError(message: string): boolean {
  return /mate changed|reload and retry|revision|conflict/i.test(message);
}

export function mateWatches(
  definitions: ReadonlyArray<AutomationDefinition>,
  threadId: ThreadId,
): AutomationDefinition[] {
  return definitions
    .filter(
      (definition) =>
        definition.targetThreadId === threadId &&
        definition.schedule.type !== "project-event" &&
        definition.proposalState !== "dismissed",
    )
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));
}
