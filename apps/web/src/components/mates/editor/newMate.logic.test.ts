import { ProjectId, type ModelSelection } from "@synara/contracts";
import { MATE_TEMPLATES } from "@synara/shared/mates";
import { describe, expect, it } from "vitest";

import { blankMateEditorForm, mateCreateInput } from "./mateEditor.logic";
import {
  fillMateIdentity,
  mateIdentity,
  newMateEngineProvider,
  newMateStepIssue,
  newMateSteps,
  projectsSummary,
  toggleMateProject,
} from "./newMate.logic";

describe("newMateEngineProvider", () => {
  const base = {
    preferred: "codex" as const,
    hiddenProviders: [],
    providerOrder: [],
    hasDefaultModel: (provider: string) => provider !== "pi",
  };

  it("keeps the preferred engine while it can run or its status is still unknown", () => {
    expect(newMateEngineProvider({ ...base, statuses: [] })).toBe("codex");
    expect(
      newMateEngineProvider({
        ...base,
        statuses: [
          { provider: "codex", available: true },
          { provider: "grok", available: true },
        ],
      }),
    ).toBe("codex");
  });

  it("moves to the first available engine in the user's order when the preferred one cannot run", () => {
    expect(
      newMateEngineProvider({
        ...base,
        providerOrder: ["grok", "cursor"],
        statuses: [
          { provider: "codex", available: false },
          { provider: "pi", available: true },
          { provider: "cursor", available: true },
          { provider: "grok", available: true },
        ],
      }),
    ).toBe("grok");
  });

  it("skips hidden engines, and keeps the preferred one when nothing else can run", () => {
    expect(
      newMateEngineProvider({
        ...base,
        hiddenProviders: ["codex", "grok"],
        statuses: [
          { provider: "codex", available: true },
          { provider: "grok", available: true },
          { provider: "cursor", available: true },
        ],
      }),
    ).toBe("cursor");
    expect(
      newMateEngineProvider({
        ...base,
        statuses: [
          { provider: "codex", available: false },
          { provider: "grok", available: false },
        ],
      }),
    ).toBe("codex");
  });
});

const engine = { provider: "codex", model: "gpt-5-codex" } as ModelSelection;
const blank = blankMateEditorForm({ modelSelection: engine, mascotIndex: 0 });
const web = ProjectId.makeUnsafe("web");
const api = ProjectId.makeUnsafe("api");

describe("newMateSteps", () => {
  it("opens on the mate itself, after the computer only when there is more than one", () => {
    expect(newMateSteps(true)).toEqual(["computer", "mate"]);
    expect(newMateSteps(false)).toEqual(["mate"]);
  });
});

describe("newMateStepIssue", () => {
  it("lets the computer step through and holds Create until the mate has a name", () => {
    expect(newMateStepIssue("computer", blank)).toBeNull();
    expect(newMateStepIssue("mate", blank)).toBe("name-required");
    expect(newMateStepIssue("mate", { ...blank, name: "  " })).toBe("name-required");
    expect(newMateStepIssue("mate", { ...blank, name: "Web" })).toBeNull();
  });

  it("holds Create while no project is chosen", () => {
    const noProjects = { ...blank, name: "Web", scopeMode: "chosen" as const, projectIds: [] };
    expect(newMateStepIssue("mate", noProjects)).toBe("projects-required");
    expect(newMateStepIssue("mate", { ...noProjects, projectIds: [web] })).toBeNull();
  });
});

describe("fillMateIdentity", () => {
  const [frontend, backend] = MATE_TEMPLATES;
  if (!frontend || !backend) throw new Error("expected the Frontend and Backend presets");
  const empty = mateIdentity(blank);

  it("fills a blank mate from a preset, and Blank empties it again", () => {
    const picked = fillMateIdentity(blank, empty, frontend);
    expect(mateIdentity(picked.form)).toEqual(mateIdentity(frontend));
    const back = fillMateIdentity(picked.form, picked.filled, empty);
    expect(mateIdentity(back.form)).toEqual(empty);
    expect(back.filled).toEqual(empty);
  });

  it("keeps what the user typed and fills only the rest", () => {
    const typed = { ...blank, name: "Billing", instructions: "Only touch apps/billing." };
    const picked = fillMateIdentity(typed, empty, frontend);
    expect(picked.form).toMatchObject({
      name: "Billing",
      role: frontend.role,
      mascot: frontend.mascot,
      instructions: "Only touch apps/billing.",
    });
  });

  it("moves from one preset to another, but not over a field the user changed since", () => {
    const first = fillMateIdentity(blank, empty, frontend);
    const edited = { ...first.form, role: "Checkout screens" };
    const second = fillMateIdentity(edited, first.filled, backend);
    expect(second.form).toMatchObject({
      name: backend.name,
      role: "Checkout screens",
      mascot: backend.mascot,
      instructions: backend.instructions,
    });
  });

  it("never touches where it works, its engine or what it does with new work", () => {
    const chosen = {
      ...blank,
      scopeMode: "chosen" as const,
      projectIds: [web],
      autonomy: "ask" as const,
    };
    const picked = fillMateIdentity(chosen, empty, frontend).form;
    expect(picked).toMatchObject({
      scopeMode: "chosen",
      projectIds: [web],
      modelSelection: engine,
      autonomy: "ask",
    });
  });

  it("creates with the user's own values, not the preset's, once they are changed", () => {
    const picked = fillMateIdentity(blank, empty, frontend).form;
    const custom = { ...picked, name: "Pixel", role: "Design QA", instructions: "" };
    const input = mateCreateInput(custom, "request-1");
    expect(input).toMatchObject({ name: "Pixel", role: "Design QA", autonomy: "auto" });
    expect(input).not.toHaveProperty("instructions");
  });
});

describe("projects", () => {
  const projects = [{ id: "api" }, { id: "web" }, { id: "docs" }];

  it("summarizes every project or the chosen ones in list order", () => {
    expect(projectsSummary(blank, projects)).toEqual({ all: true });
    expect(projectsSummary({ scopeMode: "chosen", projectIds: [web, api] }, projects)).toEqual({
      all: false,
      chosen: [{ id: "api" }, { id: "web" }],
    });
  });

  it("starts in the picked project alone when it started in every project", () => {
    expect(toggleMateProject(blank, web)).toEqual({ scopeMode: "chosen", projectIds: [web] });
  });

  it("adds and removes chosen projects", () => {
    const one = { scopeMode: "chosen" as const, projectIds: [web] };
    expect(toggleMateProject(one, api)).toEqual({ scopeMode: "chosen", projectIds: [web, api] });
    expect(toggleMateProject(one, web)).toEqual({ scopeMode: "chosen", projectIds: [] });
  });
});
