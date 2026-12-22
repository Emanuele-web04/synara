const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

export interface SqliteMemoryBudget {
  /** `PRAGMA cache_size` value: negative KiB, i.e. `-(bytes / 1024)`. */
  readonly cacheSizePragma: number;
  readonly mmapSizeBytes: number;
}

// Keep mmap_size at 0 so reads use the OS page cache via pread without pinning
// hundreds of MiB of mapped database pages inside the server process RSS.
export function resolveSqliteMemoryBudget(totalMemoryBytes: number): SqliteMemoryBudget {
  const total = Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0 ? totalMemoryBytes : 0;
  if (total >= 24 * GIB) {
    return { cacheSizePragma: -(16 * MIB) / 1024, mmapSizeBytes: 0 };
  }
  if (total >= 12 * GIB) {
    return { cacheSizePragma: -(12 * MIB) / 1024, mmapSizeBytes: 0 };
  }
  return { cacheSizePragma: -(8 * MIB) / 1024, mmapSizeBytes: 0 };
}
