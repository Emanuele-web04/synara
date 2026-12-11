import { describe, expect, it } from "vitest";

import { resolveSqliteMemoryBudget } from "./sqliteMemoryBudget.ts";

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

describe("resolveSqliteMemoryBudget", () => {
  it("bounds the heap cache and maps large event logs on 24 GB hosts and above", () => {
    expect(resolveSqliteMemoryBudget(32 * GIB)).toEqual({
      cacheSizePragma: -32768,
      mmapSizeBytes: GIB,
    });
    expect(resolveSqliteMemoryBudget(24 * GIB)).toEqual(resolveSqliteMemoryBudget(64 * GIB));
  });

  it("scales down the budget on 16 GB hosts", () => {
    expect(resolveSqliteMemoryBudget(16 * GIB)).toEqual({
      cacheSizePragma: -24576,
      mmapSizeBytes: 512 * MIB,
    });
  });

  it("uses the small budget on 8 GB hosts and for unknown memory", () => {
    const small = { cacheSizePragma: -16384, mmapSizeBytes: 256 * MIB };
    expect(resolveSqliteMemoryBudget(8 * GIB)).toEqual(small);
    expect(resolveSqliteMemoryBudget(0)).toEqual(small);
    expect(resolveSqliteMemoryBudget(Number.NaN)).toEqual(small);
  });
});
