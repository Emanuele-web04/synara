import { Effect, Layer } from "effect";

import {
  browseWorkspaceEntries,
  clearWorkspaceIndexCache,
  createWorkspaceFolder,
  discoverProjectScripts,
  listWorkspaceDirectories,
  prewarmWorkspaceSearchIndex,
  resolveWorkspaceFileBySuffix,
  resolveWorkspaceFileReferences,
  resolveWorkspaceEntry,
  searchLocalEntries,
  searchWorkspaceContent,
  searchWorkspaceEntries,
} from "../../workspaceEntries";
import { toWorkspaceEntriesError, WorkspaceEntries } from "../Services/WorkspaceEntries";

export const WorkspaceEntriesLive = Layer.succeed(WorkspaceEntries, {
  browse: (input) =>
    Effect.tryPromise({
      try: () => browseWorkspaceEntries(input),
      catch: (cause) => toWorkspaceEntriesError("browse filesystem", cause),
    }),
  createFolder: (input) =>
    Effect.tryPromise({
      try: () => createWorkspaceFolder(input),
      catch: (cause) => toWorkspaceEntriesError("create folder", cause),
    }),
  search: (input) =>
    Effect.tryPromise({
      try: () => searchWorkspaceEntries(input),
      catch: (cause) => toWorkspaceEntriesError("search workspace entries", cause),
    }),
  searchContent: (input) =>
    Effect.tryPromise({
      try: (signal) => searchWorkspaceContent(input, signal),
      catch: (cause) => toWorkspaceEntriesError("search workspace content", cause),
    }),
  prewarmSearchIndex: (input) => Effect.sync(() => prewarmWorkspaceSearchIndex(input)),
  discoverScripts: (input) =>
    Effect.tryPromise({
      try: () => discoverProjectScripts(input),
      catch: (cause) => toWorkspaceEntriesError("discover project scripts", cause),
    }),
  listDirectories: (input) =>
    Effect.tryPromise({
      try: () => listWorkspaceDirectories(input),
      catch: (cause) => toWorkspaceEntriesError("list workspace directories", cause),
    }),
  searchLocal: (input) =>
    Effect.tryPromise({
      try: (signal) => searchLocalEntries(input, signal),
      catch: (cause) => toWorkspaceEntriesError("search local entries", cause),
    }),
  resolveFileBySuffix: (input) =>
    Effect.tryPromise({
      try: () => resolveWorkspaceFileBySuffix(input),
      catch: (cause) => toWorkspaceEntriesError("resolve workspace file by suffix", cause),
    }),
  resolveFileReferences: (input) =>
    Effect.tryPromise({
      try: () => resolveWorkspaceFileReferences(input),
      catch: (cause) => toWorkspaceEntriesError("resolve workspace file references", cause),
    }),
  resolveEntry: (input) =>
    Effect.tryPromise({
      try: () => resolveWorkspaceEntry(input),
      catch: (cause) => toWorkspaceEntriesError("resolve workspace entry", cause),
    }),
  invalidate: (cwd) => Effect.sync(() => clearWorkspaceIndexCache(cwd)),
});
