import {
  type LibraryCommit,
  type LibraryEntry,
  type ProjectAgentLibraryStatusResult,
  type ProjectId,
} from "@synara/contracts";
import { LIBRARY_UPLOAD_ROUTE_PATH } from "@synara/shared/binaryTransfer";
import { useEffect, useRef, useState } from "react";

import { DEFAULT_EXPANDED_DIRECTORIES } from "./libraryPanel.logic";
import { resolveWsHttpUrl } from "~/lib/wsHttpUrl";
import { readNativeApi } from "~/nativeApi";

const ROOT_DIRECTORY = "";

// Module scope: value blocks (ternaries, `?.`) inside try/catch bodies trip React Compiler bailouts.
const libraryErrorMessage = (cause: unknown, fallback: string) =>
  cause instanceof Error ? cause.message : fallback;

const libraryUploadErrorMessage = (payload: unknown, status: number) => {
  const message = (payload as { readonly error?: unknown } | null)?.error;
  return typeof message === "string" ? message : `Library upload failed with status ${status}.`;
};

type NativeLibraryApi = NonNullable<ReturnType<typeof readNativeApi>>["projectAgent"]["library"];

export function useGroupLibrary(input: {
  readonly projectId: ProjectId | null;
  readonly enabled: boolean;
}) {
  const [root, setRoot] = useState<string | null>(null);
  const [entriesByDir, setEntriesByDir] = useState<ReadonlyMap<string, readonly LibraryEntry[]>>(
    new Map(),
  );
  const [status, setStatus] = useState<ProjectAgentLibraryStatusResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const projectIdRef = useRef(input.projectId);
  const loadGeneration = useRef(0);
  const loadedDirs = useRef<ReadonlySet<string>>(new Set());
  const refreshInFlightRef = useRef<Promise<void> | null>(null);
  const refreshQueuedRef = useRef(false);

  const load = () => {
    const api = readNativeApi();
    const projectId = projectIdRef.current;
    if (!input.enabled || !projectId || !api?.projectAgent) return;
    if (refreshInFlightRef.current !== null) {
      refreshQueuedRef.current = true;
      return;
    }
    const generation = loadGeneration.current;
    const stillCurrent = () =>
      projectIdRef.current === projectId && loadGeneration.current === generation;
    const dirs = new Set(loadedDirs.current);
    dirs.add(ROOT_DIRECTORY);
    let refreshFailed = false;
    const run = (async () => {
      const updates = new Map<string, readonly LibraryEntry[]>();
      let nextRoot: string | null = null;
      await Promise.all(
        Array.from(dirs, async (dir) => {
          const listArgs =
            dir === ROOT_DIRECTORY ? { projectId } : { projectId, relativePath: dir };
          try {
            const listed = await api.projectAgent.library.list(listArgs);
            if (!stillCurrent()) return;
            updates.set(dir, listed.entries);
            if (dir === ROOT_DIRECTORY) nextRoot = listed.root;
          } catch (cause) {
            if (!stillCurrent()) return;
            refreshFailed = true;
            setError(libraryErrorMessage(cause, "Failed to refresh the library."));
          }
        }),
      );
      if (stillCurrent() && updates.size > 0) {
        setEntriesByDir((current) => {
          const next = new Map(current);
          for (const [dir, entries] of updates) {
            next.set(dir, entries);
          }
          return next;
        });
        if (nextRoot !== null) setRoot(nextRoot);
      }
      await refreshStatus(projectId);
      if (stillCurrent() && !refreshFailed) setError(null);
    })();
    refreshInFlightRef.current = run;
    void run.finally(() => {
      refreshInFlightRef.current = null;
      if (!refreshQueuedRef.current) return;
      refreshQueuedRef.current = false;
      if (stillCurrent()) load();
    });
  };

  useEffect(() => {
    const projectId = input.projectId;
    projectIdRef.current = projectId;
    loadGeneration.current += 1;
    setBusy(false);
    const api = readNativeApi();
    if (!input.enabled || !projectId || !api?.projectAgent) {
      setRoot(null);
      setEntriesByDir(new Map());
      setStatus(null);
      loadedDirs.current = new Set();
      return;
    }
    const generation = loadGeneration.current;
    const stillCurrent = () =>
      projectIdRef.current === projectId && loadGeneration.current === generation;
    setEntriesByDir(new Map());
    loadedDirs.current = new Set();
    void (async () => {
      try {
        const [listed, nextStatus] = await Promise.all([
          api.projectAgent.library.list({ projectId }),
          api.projectAgent.library.status({ projectId }),
        ]);
        const rootDirs = listed.entries.filter(
          (entry) =>
            entry.kind === "directory" && DEFAULT_EXPANDED_DIRECTORIES.has(entry.relativePath),
        );
        const childListings = await Promise.all(
          rootDirs.map((entry) =>
            api.projectAgent.library.list({
              projectId,
              relativePath: entry.relativePath,
            }),
          ),
        );
        if (!stillCurrent()) return;
        const entriesByDir = new Map<string, readonly LibraryEntry[]>([
          [ROOT_DIRECTORY, listed.entries],
        ]);
        const dirs = new Set([ROOT_DIRECTORY]);
        rootDirs.forEach((entry, index) => {
          const childEntries = childListings[index];
          if (childEntries) {
            entriesByDir.set(entry.relativePath, childEntries.entries);
            dirs.add(entry.relativePath);
          }
        });
        loadedDirs.current = dirs;
        setEntriesByDir(entriesByDir);
        setRoot(listed.root);
        setStatus(nextStatus);
        setError(null);
      } catch (cause) {
        if (!stillCurrent()) return;
        setError(libraryErrorMessage(cause, "Failed to load the library."));
      }
    })();
  }, [input.enabled, input.projectId]);

  const loadDirectory = async (relativePath: string | undefined) => {
    const api = readNativeApi();
    const projectId = projectIdRef.current;
    if (!api?.projectAgent || !projectId) return false;
    const dir = relativePath ?? ROOT_DIRECTORY;
    const listArgs = relativePath === undefined ? { projectId } : { projectId, relativePath };
    try {
      const listed = await api.projectAgent.library.list(listArgs);
      if (projectIdRef.current !== projectId) return false;
      setRoot(listed.root);
      setEntriesByDir((current) => new Map(current).set(dir, listed.entries));
      loadedDirs.current = new Set([...loadedDirs.current, dir]);
      return true;
    } catch (cause) {
      if (projectIdRef.current === projectId) {
        setError(libraryErrorMessage(cause, "Failed to list the library."));
      }
      return false;
    }
  };

  const reloadLoadedDirectories = async (projectId: ProjectId) => {
    let refreshed = true;
    // The server serializes listings under the project root lock; start each RPC after the previous reply so its timeout excludes queued reads.
    for (const dir of loadedDirs.current) {
      if (projectIdRef.current !== projectId) return false;
      const loaded = await loadDirectory(dir === ROOT_DIRECTORY ? undefined : dir);
      if (!loaded) refreshed = false;
    }
    return refreshed;
  };

  const refreshStatus = async (projectId: ProjectId) => {
    const api = readNativeApi();
    if (!api?.projectAgent) return;
    const nextStatus = await api.projectAgent.library.status({ projectId }).catch(() => null);
    if (nextStatus && projectIdRef.current === projectId) setStatus(nextStatus);
  };

  const runMutation = async (
    work: (library: NativeLibraryApi, projectId: ProjectId) => Promise<void>,
  ) => {
    const api = readNativeApi();
    const projectId = projectIdRef.current;
    if (!api?.projectAgent || !projectId) return false;
    setBusy(true);
    // No finally, a finalizer is a React Compiler bailout; the project-switch effect also resets the busy flag.
    let succeeded = false;
    try {
      await work(api.projectAgent.library, projectId);
      if (projectIdRef.current === projectId) {
        const refreshed = await reloadLoadedDirectories(projectId);
        await refreshStatus(projectId);
        if (projectIdRef.current === projectId) {
          if (refreshed) setError(null);
        }
      }
      succeeded = true;
    } catch (cause) {
      if (projectIdRef.current === projectId) {
        setError(libraryErrorMessage(cause, "Library action failed."));
      }
    }
    if (projectIdRef.current === projectId) setBusy(false);
    return succeeded;
  };

  const mkdir = async (relativePath: string) =>
    runMutation(async (library, projectId) => {
      await library.mkdir({ projectId, relativePath });
    });

  const forgetDirectory = (relativePath: string) => {
    const keep = (dir: string) => dir !== relativePath && !dir.startsWith(`${relativePath}/`);
    loadedDirs.current = new Set(Array.from(loadedDirs.current).filter(keep));
    setEntriesByDir((current) => new Map(Array.from(current).filter(([dir]) => keep(dir))));
  };

  const rename = async (from: string, to: string) =>
    runMutation(async (library, projectId) => {
      await library.rename({ projectId, from, to });
      if (projectIdRef.current === projectId) forgetDirectory(from);
    });

  const deleteEntry = async (relativePath: string) =>
    runMutation(async (library, projectId) => {
      await library.delete({ projectId, relativePath });
      if (projectIdRef.current === projectId) forgetDirectory(relativePath);
    });

  const history = async (relativePath?: string) => {
    const api = readNativeApi();
    const projectId = projectIdRef.current;
    if (!api?.projectAgent || !projectId) return [] as readonly LibraryCommit[];
    const historyArgs = relativePath === undefined ? { projectId } : { projectId, relativePath };
    try {
      const result = await api.projectAgent.library.history(historyArgs);
      return result.commits;
    } catch (cause) {
      if (projectIdRef.current === projectId) {
        setError(libraryErrorMessage(cause, "Failed to load library history."));
      }
      return [] as readonly LibraryCommit[];
    }
  };

  const restore = async (relativePath: string, sha: string) =>
    runMutation(async (library, projectId) => {
      await library.restore({ projectId, relativePath, sha });
    });

  const upload = async (relativeDirectory: string | undefined, file: File) => {
    const projectId = projectIdRef.current;
    if (!projectId) return false;
    const params = new URLSearchParams({ projectId, name: file.name });
    if (relativeDirectory) params.set("relativePath", relativeDirectory);
    setBusy(true);
    let succeeded = false;
    try {
      const url = resolveWsHttpUrl(`${LIBRARY_UPLOAD_ROUTE_PATH}?${params.toString()}`, {
        requireBackend: true,
      });
      const response = await fetch(url, {
        method: "POST",
        credentials: "include",
        body: file,
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as unknown;
        if (projectIdRef.current === projectId) {
          setError(libraryUploadErrorMessage(payload, response.status));
        }
      } else {
        if (projectIdRef.current === projectId) {
          const refreshed = await reloadLoadedDirectories(projectId);
          await refreshStatus(projectId);
          if (projectIdRef.current === projectId) {
            if (refreshed) setError(null);
          }
        }
        succeeded = true;
      }
    } catch (cause) {
      if (projectIdRef.current === projectId) {
        setError(libraryErrorMessage(cause, "Library upload failed."));
      }
    }
    if (projectIdRef.current === projectId) setBusy(false);
    return succeeded;
  };

  return {
    root,
    entriesByDir,
    status,
    error,
    busy,
    load,
    loadDirectory,
    mkdir,
    rename,
    deleteEntry,
    history,
    restore,
    upload,
    setError,
  };
}

export function useLibrarySearch(
  projectId: ProjectId | null,
  query: string,
  listing: ReadonlyMap<string, readonly LibraryEntry[]>,
) {
  const api = readNativeApi()?.projectAgent.library;
  type SearchPage = {
    projectId: ProjectId;
    query: string;
    entries: readonly LibraryEntry[];
    cursor: number | null;
    partial: boolean;
    legacy: boolean;
    error: boolean;
    busy: boolean;
  };
  const [page, setPage] = useState<SearchPage | null>(null);
  const current = page && page.projectId === projectId && page.query === query ? page : null;
  const latest = useRef<SearchPage | null>(null);
  useEffect(() => {
    latest.current = page;
  }, [page]);
  const generation = useRef(0);
  useEffect(() => {
    const request = ++generation.current;
    if (!projectId || !query || !api) {
      setPage(null);
      return;
    }
    const owner = { projectId, query };
    const shown = () => {
      const page = latest.current;
      return page && page.projectId === projectId && page.query === query ? page : null;
    };
    const timer = window.setTimeout(() => {
      void (async () => {
        const wanted = shown()?.entries.length ?? 0;
        const found = new Map<string, LibraryEntry>();
        let cursor: number | null | undefined;
        let partial = false;
        do {
          const result = await api.list(
            typeof cursor === "number" ? { projectId, query, cursor } : { projectId, query },
          );
          if (generation.current !== request) return;
          for (const entry of result.entries) found.set(entry.relativePath, entry);
          partial = partial || result.truncated === true;
          cursor = result.nextCursor;
        } while (typeof cursor === "number" && found.size < wanted);
        setPage({
          ...owner,
          entries: [...found.values()],
          cursor: cursor ?? null,
          partial,
          legacy: cursor === undefined,
          error: false,
          busy: false,
        });
      })().catch(() => {
        if (generation.current !== request || shown()) return;
        setPage({
          ...owner,
          entries: [],
          cursor: null,
          partial: false,
          legacy: true,
          error: true,
          busy: false,
        });
      });
    }, 250);
    return () => {
      ++generation.current;
      window.clearTimeout(timer);
    };
  }, [projectId, query, listing, api]);
  const more = async () => {
    if (!projectId || !api || !current || current.busy || current.cursor === null) return;
    const busy = { ...current, busy: true };
    setPage(busy);
    const settle = (next: SearchPage) => setPage((shown) => (shown === busy ? next : shown));
    await api.list({ projectId, query, cursor: current.cursor }).then(
      (result) => {
        const unique = new Map(
          [...current.entries, ...result.entries].map((entry) => [entry.relativePath, entry]),
        );
        settle({
          ...current,
          entries: [...unique.values()],
          cursor: result.nextCursor ?? null,
          busy: false,
          error: false,
          partial: current.partial || result.truncated === true,
        });
      },
      () => settle({ ...current, busy: false, error: true }),
    );
  };
  return { page: current, more };
}
