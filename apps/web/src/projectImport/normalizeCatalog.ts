// Normalizes the complete inline catalog returned by older hosts.
import {
  defaultInstanceIdForDriver,
  type ListProjectImportsResult,
  type ListProjectImportsWireResult,
  type ProjectImportAccountPending,
} from "@synara/contracts";
import { PROJECT_IMPORT_RECENT_WINDOW_MS } from "@synara/shared/projectImport";

export function normalizeProjectImportCatalog(
  result: ListProjectImportsWireResult,
): ListProjectImportsResult {
  const projects = result.projects.map((project) => {
    if (project.threadCount !== undefined) return project;
    const threads = project.threads.map((thread) => ({
      ...thread,
      providerInstanceId: thread.providerInstanceId ?? defaultInstanceIdForDriver(thread.provider),
    }));
    const pending = new Map<string, ProjectImportAccountPending>();
    let archivedCount = 0;
    let importedCount = 0;
    let lastActiveAt: string | null = null;
    for (const thread of threads) {
      if (lastActiveAt === null || thread.updatedAt > lastActiveAt) lastActiveAt = thread.updatedAt;
      if (thread.archived) archivedCount++;
      if (thread.alreadyImported) {
        importedCount++;
        continue;
      }
      const { providerInstanceId } = thread;
      const count = pending.get(providerInstanceId);
      pending.set(providerInstanceId, {
        providerInstanceId,
        active: (count?.active ?? 0) + Number(!thread.archived),
        archived: (count?.archived ?? 0) + Number(thread.archived),
      });
    }
    return {
      ...project,
      threads,
      lastActiveAt,
      threadCount: threads.length,
      archivedCount,
      importedCount,
      pendingByAccount: [...pending.values()],
      worktreeCount: 0,
      recommended:
        importedCount < threads.length &&
        lastActiveAt !== null &&
        Date.now() - Date.parse(lastActiveAt) < PROJECT_IMPORT_RECENT_WINDOW_MS,
      suggestedWorkspaceRoot: null,
    };
  });
  const sources = result.sources.map((source) => {
    if (source.enabled !== undefined) return source;
    const providerInstanceId =
      source.providerInstanceId ?? defaultInstanceIdForDriver(source.provider);
    const projectCounts = projects.map(
      (project) =>
        project.threads.filter((thread) => thread.providerInstanceId === providerInstanceId).length,
    );
    return {
      ...source,
      providerInstanceId,
      sourceHome: "",
      enabled: true,
      projectCount: projectCounts.filter((count) => count > 0).length,
      sessionCount: projectCounts.reduce((total, count) => total + count, 0),
      sharedWith: [],
      truncated: false,
      destinations: [],
    };
  });
  return { projects, sources };
}
