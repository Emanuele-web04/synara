import * as fs from "node:fs/promises";
import * as path from "node:path";

import { slugifyGroupTitle } from "@synara/shared/groupSlug";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import { Effect, FileSystem, Path } from "effect";

export { slugifyGroupTitle };

const GROUP_WORKSPACE_INSTRUCTIONS = `# Hub workspace

This folder is the coordinator's scratch space for this Synara Hub.

The hub's instructions live in Synara Hub settings (Memory → Instructions).
Do not treat this folder as the source of those instructions.

Keep working files here. Do not create Studio-style Inbox/Context/Logs/Skills/Outbox
directories — those belong to Studio, not Hubs.
`;

const INSTRUCTION_FILE_NAMES = ["AGENTS.md", "CLAUDE.md"] as const;

const CLEANUP_IGNORED_ENTRY_NAMES = new Set([".DS_Store"]);
const CLEANUP_GENERATED_FILE_NAMES = new Set<string>(INSTRUCTION_FILE_NAMES);

/** Callers treat failures as non-fatal: instructions must never block creating or using the Group container */
export const ensureGroupWorkspaceInstructionsFiles = Effect.fnUntraced(function* (
  workspaceRoot: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  for (const fileName of INSTRUCTION_FILE_NAMES) {
    const filePath = path.join(workspaceRoot, fileName);
    const exists = yield* fileSystem.exists(filePath);
    if (exists) {
      continue;
    }
    yield* fileSystem.writeFileString(filePath, GROUP_WORKSPACE_INSTRUCTIONS);
  }
});

export const prepareGroupWorkspaceRoot = Effect.fnUntraced(function* (workspaceRoot: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(workspaceRoot, { recursive: true });
  yield* ensureGroupWorkspaceInstructionsFiles(workspaceRoot);
});

export interface GroupWorkspaceCleanupResult {
  readonly status: "removed" | "kept" | "skipped";
  readonly workspaceRoot: string;
}

/** Never follows symlinks and swallows errors: the group is already deleted, so cleanup must not fail it */
export const cleanupGroupWorkspaceRoot = (input: {
  readonly workspaceRoot: string;
  readonly groupsWorkspaceRoot: string;
}): Effect.Effect<GroupWorkspaceCleanupResult> =>
  Effect.promise(async () => {
    const { workspaceRoot, groupsWorkspaceRoot } = input;
    const skip = (): GroupWorkspaceCleanupResult => ({ status: "skipped", workspaceRoot });
    if (
      !isWorkspaceRootWithin(workspaceRoot, groupsWorkspaceRoot) ||
      !workspaceRootsEqual(path.dirname(workspaceRoot), groupsWorkspaceRoot)
    ) {
      return skip();
    }
    const stat = await fs.lstat(workspaceRoot).catch(() => null);
    if (stat === null || stat.isSymbolicLink() || !stat.isDirectory()) {
      return skip();
    }
    const entries = await fs.readdir(workspaceRoot, { withFileTypes: true }).catch(() => null);
    if (entries === null) {
      return skip();
    }
    for (const entry of entries) {
      if (CLEANUP_IGNORED_ENTRY_NAMES.has(entry.name)) {
        continue;
      }
      if (CLEANUP_GENERATED_FILE_NAMES.has(entry.name) && entry.isFile()) {
        const contents = await fs
          .readFile(path.join(workspaceRoot, entry.name), "utf8")
          .catch(() => null);
        if (contents === GROUP_WORKSPACE_INSTRUCTIONS) {
          continue;
        }
      }
      return { status: "kept", workspaceRoot };
    }
    const removed = await fs
      .rm(workspaceRoot, { recursive: true, force: true })
      .then(() => true)
      .catch(() => false);
    return { status: removed ? "removed" : "skipped", workspaceRoot };
  });
