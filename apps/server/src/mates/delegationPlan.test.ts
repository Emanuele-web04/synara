import { describe, expect, it } from "vitest";

import {
  briefWithPlacement,
  directDelegationRequestId,
  directDelegationTaskKey,
  isDirectDelegationRequest,
  planDelegation,
  renderDirectTaskBrief,
  type DelegationProjectCandidate,
} from "./delegationPlan.ts";

const app: DelegationProjectCandidate = { id: "p-app", title: "app", isRepo: true };
const site: DelegationProjectCandidate = { id: "p-site", title: "site", isRepo: true };
const notes: DelegationProjectCandidate = { id: "p-notes", title: "notes", isRepo: false };

const plan = (overrides: Partial<Parameters<typeof planDelegation>[0]>) =>
  planDelegation({
    mode: "do",
    targetName: "Frontend",
    autonomy: "auto",
    requestedProjectId: null,
    candidates: [app],
    ...overrides,
  });

describe("planDelegation", () => {
  it("starts the task in the target's only repository", () => {
    expect(plan({ candidates: [app, notes] })).toEqual({ kind: "task", projectId: "p-app" });
  });

  it("needs a projectId when the target works in several repositories", () => {
    const result = plan({ candidates: [app, site, notes] });
    expect(result.kind).toBe("error");
    expect(result.kind === "error" && result.message).toBe(
      "Frontend works in several repositories; pass projectId with one of: app (p-app), site (p-site).",
    );
    expect(plan({ candidates: [app, site], requestedProjectId: "p-site" })).toEqual({
      kind: "task",
      projectId: "p-site",
    });
  });

  it("refuses a project outside the target's scope and lists the ones it has", () => {
    const result = plan({ candidates: [app, notes], requestedProjectId: "p-other" });
    expect(result).toEqual({
      kind: "error",
      message:
        "Frontend does not work in project p-other. Its projects: app (p-app), notes (p-notes).",
    });
    expect(plan({ candidates: [], requestedProjectId: "p-other" }).kind).toBe("error");
  });

  it("falls back to the chat without a repository, for ask, and for a mate that asks first", () => {
    expect(plan({ candidates: [notes] })).toEqual({ kind: "ask", reason: "no-repository" });
    expect(plan({ candidates: [] })).toEqual({ kind: "ask", reason: "no-repository" });
    expect(plan({ mode: "ask" })).toEqual({ kind: "ask", reason: "asked" });
    // "ask" mode never checks the project.
    expect(plan({ mode: "ask", requestedProjectId: "p-other" })).toEqual({
      kind: "ask",
      reason: "asked",
    });
    expect(plan({ autonomy: "ask" })).toEqual({ kind: "ask", reason: "asks-before-starting" });
    // A mate that asks first still refuses a project it does not work in.
    expect(plan({ autonomy: "ask", requestedProjectId: "p-other" }).kind).toBe("error");
  });

  it("names at most 12 projects in an error", () => {
    const many = Array.from({ length: 14 }, (_, index) => ({
      id: `p${index}`,
      title: `repo${index}`,
      isRepo: true,
    }));
    const result = plan({ candidates: many });
    expect(result.kind === "error" && result.message).toMatch(/repo11 \(p11\) \+2 more\.$/u);
  });

  it("uses a named non-repository project as asked", () => {
    expect(plan({ candidates: [app, notes], requestedProjectId: "p-notes" })).toEqual({
      kind: "task",
      projectId: "p-notes",
    });
  });
});

describe("briefWithPlacement", () => {
  it("adds the project and base branch the brief does not already name", () => {
    expect(briefWithPlacement("Fix the picker.", { projectName: "app", baseRef: "fix-x" })).toBe(
      "Fix the picker.\n\nProject: app. Start from branch fix-x.",
    );
    expect(briefWithPlacement("Fix the picker on fix-x.", { baseRef: "fix-x" })).toBe(
      "Fix the picker on fix-x.",
    );
    expect(briefWithPlacement("Fix it.", {})).toBe("Fix it.");
  });
});

describe("directDelegationRequestId", () => {
  it("names the Hub request of a direct hand-off's task", () => {
    expect(directDelegationRequestId("d123")).toBe("mates:d123");
    expect(isDirectDelegationRequest("mates:d123", "d123")).toBe(true);
    expect(isDirectDelegationRequest("mates:d1234", "d123")).toBe(false);
    expect(isDirectDelegationRequest("fix-picker", "d123")).toBe(false);
  });
});

describe("renderDirectTaskBrief", () => {
  it("adds who asked, the target's scope paths and skills, and the house ending", () => {
    expect(
      renderDirectTaskBrief({
        brief: "  Fix the picker.  ",
        fromName: "SynMate",
        target: {
          name: "Frontend",
          role: "Web UI",
          scopePaths: ["apps/web/**"],
          pinnedSkills: [{ name: "ui", path: "/skills/ui/SKILL.md" }],
        },
      }).split("\n"),
    ).toEqual([
      "Fix the picker.",
      "",
      "SynMate handed this to Frontend (Web UI).",
      "Keep your changes inside apps/web/**; changes outside them are flagged to the user.",
      "Pinned skills (read the SKILL.md and follow it whenever it applies):",
      "- ui: /skills/ui/SKILL.md",
      "When done, commit your work on this branch, then say what you did and what you did not verify, in at most 3 lines.",
    ]);
    const plain = renderDirectTaskBrief({
      brief: "Fix it.",
      fromName: "QA",
      target: { name: "Docs", role: "", scopePaths: [], pinnedSkills: [] },
    });
    expect(plain).toContain("QA handed this to Docs (general).");
    expect(plain).not.toMatch(/Keep your changes|Pinned skills/u);
  });
});

describe("directDelegationTaskKey", () => {
  it("is a valid Hub task key of its own", () => {
    expect(directDelegationTaskKey("dAb_9")).toBe("delegation:dab_9");
  });
});
