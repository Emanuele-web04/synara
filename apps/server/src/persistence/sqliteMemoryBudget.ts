const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export interface SqliteMemoryBudget {
  /** `PRAGMA cache_size` value: negative KiB, i.e. `-(bytes / 1024)`. */
  readonly cacheSizePragma: number;
  readonly mmapSizeBytes: number;
}

/** A short mmap window forces reads beyond it into SQLite's heap cache; the OS can reclaim clean mapped pages. */
export function resolveSqliteMemoryBudget(totalMemoryBytes: number): SqliteMemoryBudget {
  const total = Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0 ? totalMemoryBytes : 0;
  if (total >= 24 * GIB) {
    return { cacheSizePragma: -(64 * MIB) / 1024, mmapSizeBytes: GIB };
  }
  if (total >= 12 * GIB) {
    return { cacheSizePragma: -(48 * MIB) / 1024, mmapSizeBytes: 512 * MIB };
  }
  return { cacheSizePragma: -(24 * MIB) / 1024, mmapSizeBytes: 256 * MIB };
}
