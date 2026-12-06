// FILE: sqliteMemoryBudget.ts
// Purpose: Sizes SQLite's page cache and mmap window to the host's physical memory.
// Layer: Persistence tuning (pure; no runtime dependencies).

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export interface SqliteMemoryBudget {
  /** `PRAGMA cache_size` value: negative KiB, i.e. `-(bytes / 1024)`. */
  readonly cacheSizePragma: number;
  /** `PRAGMA mmap_size` value in bytes. */
  readonly mmapSizeBytes: number;
}

/**
 * The event log can grow large, so the 2 MB SQLite default page cache thrashes
 * during projector replay and large snapshot reads. At the same time, SQLite's
 * heap page cache and mmap'd pages stay resident in the backend's macOS
 * physical footprint across streaming bursts and multi-thread runs. Keep the
 * cache comfortably above the 2 MB default (8,192 4 KB pages on 24 GB+ hosts)
 * while capping both ceilings so sustained streaming cannot balloon RSS.
 */
export function resolveSqliteMemoryBudget(totalMemoryBytes: number): SqliteMemoryBudget {
  const total = Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0 ? totalMemoryBytes : 0;
  if (total >= 24 * GIB) {
    return { cacheSizePragma: -(32 * MIB) / 1024, mmapSizeBytes: 64 * MIB };
  }
  if (total >= 12 * GIB) {
    return { cacheSizePragma: -(24 * MIB) / 1024, mmapSizeBytes: 32 * MIB };
  }
  return { cacheSizePragma: -(16 * MIB) / 1024, mmapSizeBytes: 16 * MIB };
}
