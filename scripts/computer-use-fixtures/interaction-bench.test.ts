import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("requires the submit handler to have captured the requested values exactly once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "synara-form-receipt-"));
  try {
    const before = {
      fixtureId: "owned-test-app",
      running: true,
      windowVisible: true,
      hidden: false,
      pid: 17,
      windowId: 72,
      sampleId: "before",
      name: "",
      city: "",
      menuCount: 0,
      submissionCount: 0,
      submission: [],
      scrollY: 0,
      visibleRows: ["Row 1"],
    };
    const beforeFile = join(dir, "before.json");
    const afterFile = join(dir, "after.json");
    await writeFile(beforeFile, JSON.stringify(before));
    const check = async (submission: string[], submissionCount: number, sampleId: string) => {
      await writeFile(
        afterFile,
        JSON.stringify({
          ...before,
          name: "Aster",
          city: "Turin",
          sampleId,
          submissionCount,
          submission,
        }),
      );
      const cmd = fileURLToPath(new URL("./interaction-bench.mjs", import.meta.url));
      return spawnSync(process.execPath, [cmd, "receipt", "form", beforeFile, afterFile]).status;
    };
    expect(await check(["Aster", "Turin"], 1, "after")).toBe(0);
    expect(await check(["Aster", ""], 1, "after")).toBe(1);
    expect(await check(["Aster", "Turin"], 2, "after")).toBe(1);
    expect(await check(["Aster", "Turin"], 1, "before")).toBe(1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
