// FILE: scripts/build-browser-extension.mjs
// Purpose: Bundles the Synara Browser MV3 extension into dist-electron/browser-extension,
//          ready to load unpacked for development. Builds with the repo's own Bun,
//          so no extra bundler ships for one small worker.
// Layer: Desktop build script

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const source = path.join(root, "extension");
const out = path.join(root, "dist-electron/browser-extension");

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

for (const entry of ["background", "options"]) {
  execFileSync(
    process.env.BUN_BINARY ?? "bun",
    [
      "build",
      path.join(source, "src", `${entry}.ts`),
      "--target=browser",
      "--format=esm",
      "--outfile",
      path.join(out, `${entry}.js`),
    ],
    { stdio: "inherit" },
  );
}

for (const file of ["manifest.json", "options.html"]) {
  fs.copyFileSync(path.join(source, file), path.join(out, file));
}
fs.copyFileSync(path.join(source, "NOTICE"), path.join(out, "NOTICE"));

const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
process.stdout.write(
  `Synara Browser ${manifest.version} built at ${path.relative(root, out)} (${fs.readdirSync(out).length} files)\n`,
);
