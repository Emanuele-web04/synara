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
 * Bound SQLite's private page cache while keeping large event logs readable
 * through file-backed mappings. The OS can reclaim clean mapped pages.
 * A short mmap window forces reads beyond it into SQLite's heap cache.
 */
export function resolveSqliteMemoryBudget(totalMemoryBytes: number): SqliteMemoryBudget {
  const total = Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0 ? totalMemoryBytes : 0;
  if (total >= 24 * GIB) {
    return { cacheSizePragma: -(32 * MIB) / 1024, mmapSizeBytes: GIB };
  }
  if (total >= 12 * GIB) {
    return { cacheSizePragma: -(24 * MIB) / 1024, mmapSizeBytes: 512 * MIB };
  }
  return { cacheSizePragma: -(16 * MIB) / 1024, mmapSizeBytes: 256 * MIB };
}
