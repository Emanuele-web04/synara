import type { ProviderKind } from "@synara/contracts";

import { PROVIDER_DESCRIPTOR_BY_KIND } from "./providerMetadata";
import { isWorkspaceRootWithin, normalizeWorkspaceRootForComparison } from "./threadWorkspace";

const MULTI_FOLDER_PROVIDERS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "antigravity",
]);

/** Providers that can't be granted the extra folders are refused rather than silently dropping them; worktree chats are fine. */
export function projectFoldersSessionIssue(input: { readonly provider: string }): string | null {
  if (!MULTI_FOLDER_PROVIDERS.has(input.provider)) {
    const name = PROVIDER_DESCRIPTOR_BY_KIND[input.provider as ProviderKind]?.displayName;
    return `${name ?? input.provider} cannot access a project's additional folders. Use Codex, Claude or Antigravity for this multi-folder project.`;
  }
  return null;
}

function isAbsoluteFolderPath(path: string): boolean {
  return /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path.trim());
}

function folderName(path: string): string {
  return path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) ?? path;
}

/** A nested folder adds no access its parent does not already grant. */
export function findProjectFolderProblem(
  paths: ReadonlyArray<string>,
  options?: { readonly platform?: string },
): string | null {
  if (paths.length === 0) return "Add at least one folder.";
  for (const path of paths) {
    if (!isAbsoluteFolderPath(path)) return `Use an absolute path: ${path}`;
  }
  for (let outer = 0; outer < paths.length; outer += 1) {
    for (let inner = outer + 1; inner < paths.length; inner += 1) {
      const left = paths[outer]!;
      const right = paths[inner]!;
      if (
        normalizeWorkspaceRootForComparison(left, options) ===
        normalizeWorkspaceRootForComparison(right, options)
      ) {
        return `${folderName(right)} is already in this project.`;
      }
      if (isWorkspaceRootWithin(right, left, options)) {
        return `${folderName(right)} is inside ${folderName(left)}. Add only one of them.`;
      }
      if (isWorkspaceRootWithin(left, right, options)) {
        return `${folderName(left)} is inside ${folderName(right)}. Add only one of them.`;
      }
    }
  }
  return null;
}

export function deriveProjectFolderLabels(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const segments = paths.map((path) => path.replace(/\\/g, "/").split("/").filter(Boolean));
  const labels = segments.map((parts, index) => parts.at(-1) ?? paths[index]!);
  for (let depth = 2; depth <= 8; depth += 1) {
    const counts = new Map<string, number>();
    for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
    let changed = false;
    labels.forEach((label, index) => {
      const parts = segments[index]!;
      if ((counts.get(label) ?? 0) > 1 && parts.length >= depth) {
        labels[index] = parts.slice(-depth).join("/");
        changed = true;
      }
    });
    if (!changed) break;
  }
  return labels;
}

export function buildProjectFoldersPreamble(input: {
  readonly primaryFolder: string;
  readonly additionalFolders: ReadonlyArray<string>;
  readonly worktreeOf?: string | null | undefined;
}): string | null {
  if (input.additionalFolders.length === 0) return null;
  const paths = [input.primaryFolder, ...input.additionalFolders];
  const labels = deriveProjectFolderLabels(paths);
  const worktreeOf = input.worktreeOf?.trim() ? input.worktreeOf : null;
  return [
    "<project_folders>",
    "This project spans several folders. You can read and edit all of them:",
    ...paths.map(
      (path, index) =>
        `- ${labels[index]}: ${path}${
          index === 0 ? (worktreeOf ? ` (primary, worktree of ${worktreeOf})` : " (primary)") : ""
        }`,
    ),
    ...(worktreeOf
      ? [
          "Edit the primary folder only inside its worktree path above, never in the original checkout. The other folders are not isolated: edits there apply directly.",
        ]
      : []),
    "Use absolute paths for files outside the primary folder.",
    "</project_folders>",
  ].join("\n");
}
