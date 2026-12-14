// FILE: skillsReactQuery.test.ts
// Purpose: Locks down the skill manager data layer: inventory key shape, project/global
// targets, inventory invalidation fan-out, mutation refresh, and error text mapping.

import { SkillNamePattern } from "@synara/contracts";
import type { NativeApi, SkillInventoryResult } from "@synara/contracts";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureNativeApi } from "~/nativeApi";
import {
  createSkill,
  deleteSkill,
  importSkill,
  importSkillFolderName,
  invalidateSkillsQueries,
  portableSkillFolderName,
  skillContentQueryOptions,
  skillMutationErrorMessage,
  skillsInventoryQueryOptions,
  skillsQueryKeys,
  skillTargetFor,
  writeSkill,
} from "./skillsReactQuery";

vi.mock("~/nativeApi", () => ({
  ensureNativeApi: vi.fn(),
}));

const TARGET = { scope: "global", relativePath: "my-skill/SKILL.md" } as const;

function fakeInventory(): SkillInventoryResult {
  return {
    entries: [],
    roots: [],
    diagnostics: [],
    disabled: { global: [], project: [] },
    synaraSkillsDir: "/home/user/.synara/skills",
    generatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function stubSkillsApi(skills: Record<string, unknown>): void {
  vi.mocked(ensureNativeApi).mockReturnValue({ skills } as unknown as NativeApi);
}

beforeEach(() => {
  vi.mocked(ensureNativeApi).mockReset();
});

afterEach(() => {
  vi.mocked(ensureNativeApi).mockReset();
});

describe("skillsQueryKeys", () => {
  it("keeps the inventory key scoped by cwd, provider, and instance", () => {
    expect(skillsQueryKeys.all).toEqual(["skills"]);
    expect(skillsQueryKeys.inventoryAll).toEqual(["skills", "inventory"]);
    expect(skillsQueryKeys.inventory(null)).toEqual(["skills", "inventory", null, null, null]);
    expect(skillsQueryKeys.inventory("/repo", "codex", "codex-work")).toEqual([
      "skills",
      "inventory",
      "/repo",
      "codex",
      "codex-work",
    ]);
    expect(skillsQueryKeys.inventory("/repo")).not.toEqual(
      skillsQueryKeys.inventory("/repo", "codex"),
    );
    expect(skillsQueryKeys.inventory("/repo", "codex")).not.toEqual(
      skillsQueryKeys.inventory("/repo", "codex", "codex-work"),
    );
  });

  it("keeps the inventory key under the invalidated prefix", () => {
    expect(skillsQueryKeys.inventory("/repo", "codex", null).slice(0, 2)).toEqual([
      ...skillsQueryKeys.inventoryAll,
    ]);
  });
});

describe("skillsInventoryQueryOptions", () => {
  it("reads the inventory with the key and freshness the manager expects", async () => {
    const getInventory = vi.fn(async () => fakeInventory());
    stubSkillsApi({ getInventory });

    const options = skillsInventoryQueryOptions({ cwd: "/repo", provider: "codex" });
    expect(options.queryKey).toEqual(["skills", "inventory", "/repo", "codex", null]);
    expect(options.staleTime).toBe(15_000);
    expect(options.enabled).toBe(true);
    expect(options.placeholderData).toBeUndefined();

    const queryFn = options.queryFn;
    if (typeof queryFn !== "function") throw new Error("expected a queryFn");
    await expect(queryFn({} as never)).resolves.toEqual(fakeInventory());
    // Optional contract fields are omitted rather than sent as null.
    expect(getInventory).toHaveBeenCalledWith({ cwd: "/repo", provider: "codex" });
  });

  it("honors enabled: false", () => {
    stubSkillsApi({ getInventory: vi.fn(async () => fakeInventory()) });

    const options = skillsInventoryQueryOptions({ enabled: false });
    expect(options.queryKey).toEqual(["skills", "inventory", null, null, null]);
    expect(options.enabled).toBe(false);
  });

  it("does not reuse another scope's inventory as placeholder data", () => {
    const options = skillsInventoryQueryOptions({ cwd: "/repo" });
    expect(options.placeholderData).toBeUndefined();
  });
});

describe("skillTargetFor", () => {
  it("omits cwd for global targets", () => {
    expect(skillTargetFor("global", "/repo", "my-skill/SKILL.md")).toEqual({
      scope: "global",
      relativePath: "my-skill/SKILL.md",
    });
  });

  it("carries cwd for project targets", () => {
    expect(skillTargetFor("project", "/repo", "my-skill/SKILL.md")).toEqual({
      scope: "project",
      cwd: "/repo",
      relativePath: "my-skill/SKILL.md",
    });
  });

  it("refuses a project target without a project folder", () => {
    expect(() => skillTargetFor("project", null, "my-skill/SKILL.md")).toThrow();
  });
});

describe("portableSkillFolderName", () => {
  it("drops a plugin namespace so the copy target passes the skill name rule", () => {
    // A plugin skill is invoked as `document-skills:pdf`; the manager refuses a
    // colon in the folder it creates, so the copy target must not carry it.
    expect(portableSkillFolderName("document-skills:pdf")).toBe("pdf");
    expect(SkillNamePattern.test(portableSkillFolderName("document-skills:pdf"))).toBe(true);
  });

  it("targets a portable folder the manager accepts for a plugin skill", () => {
    const target = skillTargetFor("global", null, portableSkillFolderName("document-skills:pdf"));
    expect(target).toEqual({ scope: "global", relativePath: "pdf" });
    expect(SkillNamePattern.test(target.relativePath)).toBe(true);
  });

  it("leaves a name that already passes the rule untouched", () => {
    expect(portableSkillFolderName("pdf-tools-2")).toBe("pdf-tools-2");
  });

  it("lowercases and dashes the parts the rule refuses", () => {
    expect(portableSkillFolderName("My Skill_v2")).toBe("my-skill-v2");
    expect(portableSkillFolderName("  --spaced--  ")).toBe("spaced");
  });

  it("yields nothing when no usable name is left", () => {
    expect(portableSkillFolderName("$$$")).toBe("");
  });
});

describe("importSkillFolderName", () => {
  it("prefills a folder name its own validator accepts", () => {
    expect(importSkillFolderName("/tmp/exports/My Skill")).toBe("my-skill");
    expect(SkillNamePattern.test(importSkillFolderName("/tmp/exports/My Skill"))).toBe(true);
  });

  it("keeps a valid folder name unchanged", () => {
    expect(importSkillFolderName("/tmp/exports/pdf-tools")).toBe("pdf-tools");
    expect(importSkillFolderName("C:\\Users\\me\\exports\\pdf-tools")).toBe("pdf-tools");
  });

  it("prefills nothing rather than a name the validator would refuse", () => {
    expect(importSkillFolderName("/tmp/exports/$$$")).toBe("");
  });
});

describe("invalidateSkillsQueries", () => {
  it("replaces a pending initial read when a mutation completes", async () => {
    const client = new QueryClient();
    const queryFn = vi
      .fn(async () => "fresh")
      .mockImplementationOnce(() => new Promise<string>(() => {}));
    const observer = new QueryObserver(client, { queryKey: skillsQueryKeys.inventoryAll, queryFn });
    const unsubscribe = observer.subscribe(() => {});
    try {
      await invalidateSkillsQueries(client);
      expect(observer.getCurrentResult().data).toBe("fresh");
    } finally {
      unsubscribe();
      client.clear();
    }
  });
  it("refreshes the inventory and both legacy provider-discovery keys", async () => {
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries").mockResolvedValue();

    await invalidateSkillsQueries(queryClient);

    const keys = invalidateQueries.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual([
      ["skills", "inventory"],
      ["skills", "content"],
      ["provider-discovery", "skills"],
      ["provider-discovery", "skills-catalog"],
    ]);
    queryClient.clear();
  });

  it("marks a cached inventory stale instead of dropping it", async () => {
    const queryClient = new QueryClient();
    const options = skillsInventoryQueryOptions({ cwd: "/repo" });
    queryClient.setQueryData(options.queryKey, fakeInventory());

    await invalidateSkillsQueries(queryClient);

    expect(queryClient.getQueryState(options.queryKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryData(options.queryKey)).toEqual(fakeInventory());
    queryClient.clear();
  });
});

describe("skill mutation helpers", () => {
  const operations = [
    ["write", writeSkill, {}],
    ["create", createSkill, {}],
    ["delete", deleteSkill, {}],
    ["import", importSkill, {}],
  ] as const;

  it.each(operations)("%s calls the native API and refreshes skills", async (name, run) => {
    const expected = { ok: true, operation: name };
    const nativeCall = vi.fn(async () => expected);
    stubSkillsApi({ [name]: nativeCall, getInventory: vi.fn() });
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    await expect(
      (run as (client: QueryClient, input: unknown) => Promise<unknown>)(queryClient, {
        target: TARGET,
      }),
    ).resolves.toBe(expected);

    expect(nativeCall).toHaveBeenCalledWith({ target: TARGET });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["skills", "inventory"] });
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ["provider-discovery", "skills"] });
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: ["provider-discovery", "skills-catalog"],
    });
    queryClient.clear();
  });

  it("keys a skill body under the skills prefix and never refreshes for a read", async () => {
    const expected = { ok: true, operation: "read" };
    const nativeCall = vi.fn(async () => expected);
    stubSkillsApi({ read: nativeCall, getInventory: vi.fn() });
    const options = skillContentQueryOptions({ cwd: "/repo", path: "/tmp/SKILL.md" });

    // A body sits under the prefix invalidateSkillsQueries refreshes, so a write
    // cannot leave a stale SKILL.md cached.
    expect(options.queryKey.slice(0, 2)).toEqual(skillsQueryKeys.contentAll);
    expect(skillsQueryKeys.content("/repo", null)).toEqual(["skills", "content", "/repo", null]);
    await expect(options.queryFn?.({} as never)).resolves.toBe(expected);
    expect(nativeCall).toHaveBeenCalledWith({ path: "/tmp/SKILL.md", cwd: "/repo" });
  });

  it("does not fetch a body without a path", async () => {
    const nativeCall = vi.fn();
    stubSkillsApi({ read: nativeCall, getInventory: vi.fn() });
    const options = skillContentQueryOptions({ path: null });

    expect(options.enabled).toBe(false);
    await expect(options.queryFn?.({} as never)).resolves.toBeNull();
    expect(nativeCall).not.toHaveBeenCalled();
  });

  it("does not refresh when the native call fails", async () => {
    stubSkillsApi({ write: vi.fn(async () => Promise.reject(new Error("boom"))) });
    const queryClient = new QueryClient();
    const invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");

    await expect(writeSkill(queryClient, { target: TARGET, contents: "# x" })).rejects.toThrow(
      "boom",
    );
    expect(invalidateQueries).not.toHaveBeenCalled();
    queryClient.clear();
  });
});

describe("skillMutationErrorMessage", () => {
  it.each([
    [{ code: "SKILL_CONFLICT" }, "changed on disk"],
    [{ code: "CONFLICT" }, "changed on disk"],
    [{ code: "SKILL_FORBIDDEN" }, "permission"],
    [{ code: "SKILL_NOT_FOUND" }, "no longer exists"],
    [{ code: "SKILL_TOO_LARGE" }, "too large"],
    [{ code: "SKILL_INVALID" }, "not valid"],
  ] as const)("maps %o by code", (error, expectedFragment) => {
    expect(skillMutationErrorMessage(error)).toContain(expectedFragment);
  });

  it.each([
    ["The skill changed on disk.", "changed on disk"],
    ["Permission denied for this root.", "permission"],
    ["No such file or directory.", "no longer exists"],
    ["File exceeds the maximum size.", "too large"],
    ["Invalid frontmatter in SKILL.md.", "not valid"],
  ] as const)("maps %s by message", (message, expectedFragment) => {
    expect(skillMutationErrorMessage({ message })).toContain(expectedFragment);
  });

  it("keeps an unmapped message but strips server paths", () => {
    const text = skillMutationErrorMessage({
      message: "Could not copy /Users/ada/private/repo/skills/secret to the target.",
    });

    expect(text).toContain("Could not copy");
    expect(text).not.toContain("/Users/ada");
    expect(text).not.toContain("secret");
  });

  it("falls back to a generic sentence for unknown shapes", () => {
    expect(skillMutationErrorMessage(undefined)).toBe("The skill change did not complete.");
    expect(skillMutationErrorMessage({ code: "SOMETHING_ELSE" })).toBe(
      "The skill change did not complete.",
    );
    expect(skillMutationErrorMessage(new Error("/Users/ada/x"))).toBe(
      "The skill change did not complete.",
    );
  });
});
