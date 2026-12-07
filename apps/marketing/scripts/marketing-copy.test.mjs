import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), "utf8");
}

test("browser quality mode freezes server-side GitHub data without changing production behavior", () => {
  const installerCount = read("src/lib/installerCount.ts");
  const releases = read("src/lib/releases.ts");
  const stars = read("src/lib/githubStars.ts");

  for (const [name, source] of [
    ["installer count", installerCount],
    ["release downloads", releases],
    ["GitHub stars", stars],
  ]) {
    assert.ok(
      source.includes('process.env.VISUAL_TEST === "1"'),
      `${name} does not honor deterministic browser quality mode`,
    );
  }

  assert.ok(installerCount.includes("return getStoredInstallerCount()"));
});
