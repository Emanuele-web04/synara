import {
  ProjectId,
  ThreadId,
  type AutomationDefinition,
  type Mate,
  type ModelSelection,
} from "@synara/contracts";
import { MATE_TEMPLATES } from "@synara/shared/mates";
import { describe, expect, it } from "vitest";

import { makeMate } from "~/mates/matesTestFixtures";

import {
  applyMateTemplate,
  availableMateTemplates,
  blankMateEditorForm,
  mateCreateInput,
  mateEditorFormFromMate,
  mateEditorIssue,
  mateScopeFromForm,
  mateUpdateInput,
  mateWatches,
  crewCreateInputs,
  findMateTemplate,
  isMateConflictError,
  missingCrewTemplates,
  rebaseMateEditorForm,
} from "./mateEditor.logic";

const luna: ModelSelection = { provider: "codex", model: "gpt-6-luna" };
const codex: ModelSelection = { provider: "codex", model: "gpt-5-codex" };
const projectA = ProjectId.makeUnsafe("project-a");
const projectB = ProjectId.makeUnsafe("project-b");

const mate = (overrides: Partial<Mate> = {}): Mate =>
  makeMate({
    role: "Interfaces",
    instructions: "Match the tokens.",
    scope: { projects: "all", paths: ["apps/web/**"] },
    modelSelection: luna,
    revision: 4,
    ...overrides,
  });

describe("templates", () => {
  it("finds templates by name, ignoring case", () => {
    expect(findMateTemplate("frontend")?.name).toBe("Frontend");
    expect(findMateTemplate("crew")).toBeNull();
    expect(findMateTemplate(undefined)).toBeNull();
  });

  it("offers only templates whose name is free", () => {
    const names = availableMateTemplates([{ name: "qa" }]).map((template) => template.name);
    expect(names).not.toContain("QA");
    expect(names).toContain("Docs");
  });

  it("lists the missing crew members in crew order", () => {
    expect(missingCrewTemplates([{ name: "Backend" }]).map((template) => template.name)).toEqual([
      "Frontend",
      "QA",
    ]);
    expect(
      missingCrewTemplates([{ name: "Frontend" }, { name: "Backend" }, { name: "QA" }]),
    ).toEqual([]);
  });

  it("fills identity from a template and keeps scope and engine", () => {
    const template = MATE_TEMPLATES.find((entry) => entry.name === "Docs")!;
    const form = applyMateTemplate(
      { ...blankMateEditorForm({ modelSelection: codex, mascotIndex: 0 }), paths: ["docs/**"] },
      template,
    );
    expect(form).toMatchObject({
      name: "Docs",
      role: template.role,
      mascot: template.mascot,
      instructions: template.instructions,
      paths: ["docs/**"],
      modelSelection: codex,
    });
  });
});

describe("validation and scope", () => {
  it("needs a name and, for chosen projects, at least one project", () => {
    const blank = blankMateEditorForm({ modelSelection: luna, mascotIndex: 2 });
    expect(blank.mascot.shape).not.toBe("synara");
    expect(mateEditorIssue(blank)).toBe("name-required");
    expect(mateEditorIssue({ ...blank, name: "  Ops ", scopeMode: "chosen" })).toBe(
      "projects-required",
    );
    expect(
      mateEditorIssue({ ...blank, name: "Ops", scopeMode: "chosen", projectIds: [projectA] }),
    ).toBe(null);
  });

  it("drops blank and duplicate path rows and keeps chosen projects unique", () => {
    const form = {
      ...blankMateEditorForm({ modelSelection: luna, mascotIndex: 0 }),
      scopeMode: "chosen" as const,
      projectIds: [projectA, projectA, projectB],
      paths: [" apps/web/** ", "", "apps/web/**", "packages/ui/**"],
    };
    expect(mateScopeFromForm(form)).toEqual({
      projects: [projectA, projectB],
      paths: ["apps/web/**", "packages/ui/**"],
    });
    expect(mateScopeFromForm({ ...form, scopeMode: "all" }).projects).toBe("all");
  });
});

describe("create", () => {
  it("trims text and omits empty optional fields", () => {
    const input = mateCreateInput(
      {
        ...blankMateEditorForm({ modelSelection: luna, mascotIndex: 0 }),
        name: " Ops ",
        role: " CI ",
      },
      "request-1",
    );
    expect(input).toMatchObject({
      requestId: "request-1",
      name: "Ops",
      role: "CI",
      autonomy: "auto",
    });
    expect(input).not.toHaveProperty("instructions");
    expect(input).not.toHaveProperty("taskModelSelection");
  });

  it("creates the missing crew from templates with stable request ids", () => {
    const inputs = crewCreateInputs({
      mates: [{ name: "QA" }],
      modelSelection: luna,
      requestId: "crew-1",
    });
    expect(inputs.map((input) => [input.name, input.requestId])).toEqual([
      ["Frontend", "crew-1:frontend"],
      ["Backend", "crew-1:backend"],
    ]);
    expect(inputs.every((input) => input.scope.projects === "all")).toBe(true);
    expect(inputs[0]!.modelSelection).toEqual(luna);
  });
});

describe("update", () => {
  it("returns null when nothing changed", () => {
    const current = mate();
    expect(mateUpdateInput(current, mateEditorFormFromMate(current))).toBeNull();
  });

  it("sends only the changed fields with the revision the editor opened", () => {
    const current = mate();
    const form = {
      ...mateEditorFormFromMate(current),
      role: "Web UI ",
      paths: ["apps/web/**", ""],
      autonomy: "ask" as const,
    };
    expect(mateUpdateInput(current, form)).toEqual({
      id: current.id,
      expectedRevision: 4,
      role: "Web UI",
      autonomy: "ask",
    });
  });

  it("clears the task engine with null and sets it with a selection", () => {
    const withTask = mate({ taskModelSelection: codex });
    expect(
      mateUpdateInput(withTask, { ...mateEditorFormFromMate(withTask), taskModelSelection: null }),
    ).toMatchObject({ taskModelSelection: null });
    const plain = mate();
    expect(
      mateUpdateInput(plain, { ...mateEditorFormFromMate(plain), taskModelSelection: codex }),
    ).toMatchObject({ taskModelSelection: codex });
  });

  it("keeps SynMate's name, role, scope, shape and tile fixed", () => {
    const main = mate({
      kind: "main",
      name: "SynMate",
      mascot: { shape: "synara", color: "#1a80fa" },
    });
    const form = {
      ...mateEditorFormFromMate(main),
      name: "Other",
      role: "Changed",
      scopeMode: "chosen" as const,
      projectIds: [projectA],
      mascot: { shape: "star" as const, color: "#e5484d" },
      pinned: true,
    };
    expect(mateUpdateInput(main, form)).toEqual({
      id: main.id,
      expectedRevision: 4,
      mascot: { shape: "synara", color: "#e5484d" },
    });
  });
});

describe("conflicts", () => {
  it("recognizes the server's conflict message", () => {
    expect(
      isMateConflictError("Failed to update the mate: The mate changed. Reload and retry."),
    ).toBe(true);
    expect(isMateConflictError("Mate was not found.")).toBe(false);
  });

  it("rebases untouched fields onto the latest mate and keeps the user's edits", () => {
    const opened = mateEditorFormFromMate(mate());
    const latest = mateEditorFormFromMate(mate({ role: "Theirs", modelSelection: codex }));
    const edited = { ...opened, role: "Mine", instructions: "New rules." };
    expect(rebaseMateEditorForm(edited, opened, latest)).toEqual({
      ...opened,
      role: "Mine",
      instructions: "New rules.",
      modelSelection: codex,
    });
  });
});

describe("mateWatches", () => {
  const chat = ThreadId.makeUnsafe("mate-chat");
  const watch = (
    id: string,
    targetThreadId: ThreadId | null,
    createdAt: string,
    proposalState: AutomationDefinition["proposalState"] = null,
    schedule: { readonly type: string } = { type: "interval" },
  ) =>
    ({ id, targetThreadId, createdAt, proposalState, schedule }) as unknown as AutomationDefinition;

  it("keeps the automations that write into the mate's chat, newest first", () => {
    const older = watch("older", chat, "2026-01-01T00:00:00.000Z");
    const newer = watch("newer", chat, "2026-02-01T00:00:00.000Z");
    const elsewhere = watch("elsewhere", ThreadId.makeUnsafe("other"), "2026-03-01T00:00:00.000Z");
    const standalone = watch("standalone", null, "2026-03-01T00:00:00.000Z");
    const dismissed = watch("dismissed", chat, "2026-03-01T00:00:00.000Z", "dismissed");
    const wiring = watch("events", chat, "2026-03-01T00:00:00.000Z", null, {
      type: "project-event",
    });
    expect(
      mateWatches([older, elsewhere, newer, standalone, dismissed, wiring], chat).map((w) => w.id),
    ).toEqual(["newer", "older"]);
  });
});
