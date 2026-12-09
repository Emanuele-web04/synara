// FILE: mateEditor.logic.ts
// Purpose: Pure rules of the mate editor: the form a mate, a template or a blank mate starts from,
//          validation, the `mates.create` input, the minimal `mates.update` input, the crew, the
//          rebase after a conflict, and error classification.
// Layer: Web domain logic (no React, no I/O)
// Exports: MateEditorForm, MATE_EDITOR_CREW_TEMPLATE, mateEditorFormFromMate, blankMateEditorForm,
//          applyMateTemplate, findMateTemplate, availableMateTemplates, missingCrewTemplates,
//          mateScopeFromForm, mateEditorIssue, mateCreateInput, crewCreateInputs, mateUpdateInput,
//          rebaseMateEditorForm, isMateConflictError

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

/** `openCreate({ template: "crew" })` opens the editor on the three-mate crew. */
export const MATE_EDITOR_CREW_TEMPLATE = "crew";

export type MateScopeMode = "all" | "chosen";

export interface MateEditorForm {
  readonly name: string;
  readonly role: string;
  readonly mascot: MateMascot;
  readonly instructions: string;
  readonly scopeMode: MateScopeMode;
  /** Kept while "All projects" is on so switching back restores the choice. */
  readonly projectIds: readonly ProjectId[];
  /** Raw path rows as typed; blank rows are dropped on save. */
  readonly paths: readonly string[];
  readonly modelSelection: ModelSelection;
  /** `null`: tasks start on the chat's engine. */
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

/** A new mate: no name, every project, the next mascot of the palette, the default engine. */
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

/** A template fills the mate's identity; scope, engine and behavior stay as chosen. */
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

/** Templates whose name no mate uses yet. */
export function availableMateTemplates(
  mates: readonly Pick<Mate, "name">[],
): readonly MateTemplate[] {
  return MATE_TEMPLATES.filter(
    (template) => !mates.some((mate) => sameName(mate.name, template.name)),
  );
}

/** The crew members that do not exist yet, in crew order. */
export function missingCrewTemplates(
  mates: readonly Pick<Mate, "name">[],
): readonly MateTemplate[] {
  const available = availableMateTemplates(mates);
  return MATE_CREW.flatMap((name) => available.filter((template) => template.name === name));
}

/** Trimmed, non-empty, unique path globs, at most the contract's limit. */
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

/** What blocks saving, or null. Lengths are capped by the fields themselves. */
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

/**
 * One create input per missing crew member, each from its template on `modelSelection`, every
 * project. Each request id derives from `requestId` so a retry of the same submit dedupes.
 */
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

/**
 * The fields of `form` that differ from `mate`, with `expectedRevision`, or null when nothing
 * changed. SynMate (kind "main") keeps its name, role, scope and shape: only its color changes.
 */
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

/**
 * "Reload and retry": a three-way merge onto the mate as it is now. A field the user did not
 * touch (still equal to the form the editor opened with) takes the latest value; an edited
 * field keeps the user's value.
 */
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

/** The server refuses a stale `expectedRevision` with "The mate changed. Reload and retry." */
export function isMateConflictError(message: string): boolean {
  return /mate changed|reload and retry|revision|conflict/i.test(message);
}

/** Automations that write into this mate's chat, newest first. The hub's own project-event
 * automation (how reports reach the mate) is wiring, not a watch, so it stays out. */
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
