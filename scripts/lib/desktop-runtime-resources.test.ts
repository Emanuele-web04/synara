import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem, Path } from "effect";

import { stageDesktopRuntimeResources } from "./desktop-runtime-resources.ts";

const notices = ["LICENSE", "ATTRIBUTION.md"];

it.layer(NodeServices.layer)("stageDesktopRuntimeResources", (it) => {
  it.effect("preserves runtime assets and the complete repository notices", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "synara-runtime-resources-" });
      const repositoryRoot = path.join(root, "repository");
      const buildResources = path.join(root, "resources");
      const runtimeResources = path.join(root, "prod-resources");
      const runtimeFiles = [
        "icon.icns",
        "icon.ico",
        "app-icon-macos.png",
        "app-icon-linux.png",
        "app-icon-windows.ico",
        "synara.png",
        "entitlements.mac.plist",
        "nested/runtime.dat",
      ];
      const bundleOnlyFiles = [
        "Assets.car",
        "Synara.icns",
        "dmgly/assets/dmg-background.png",
        "dmgly/assets/app-icon.png",
        "cua-driver/cua-driver",
        "cloudflared/cloudflared",
      ];

      for (const file of [...runtimeFiles, ...bundleOnlyFiles]) {
        const target = path.join(buildResources, file);
        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, `contents of ${file}`);
      }
      yield* fs.makeDirectory(repositoryRoot);
      for (const notice of notices) {
        yield* fs.writeFileString(path.join(repositoryRoot, notice), `full text of ${notice}\n©\n`);
        yield* fs.writeFileString(path.join(buildResources, notice), "stale staged notice");
      }

      yield* stageDesktopRuntimeResources(buildResources, runtimeResources, repositoryRoot);

      for (const notice of notices) {
        assert.deepEqual(
          yield* fs.readFile(path.join(runtimeResources, notice)),
          yield* fs.readFile(path.join(repositoryRoot, notice)),
        );
      }
      for (const file of runtimeFiles) {
        assert.equal(
          yield* fs.readFileString(path.join(runtimeResources, file)),
          `contents of ${file}`,
        );
      }
      for (const entry of ["Assets.car", "Synara.icns", "dmgly", "cua-driver", "cloudflared"]) {
        assert.equal(yield* fs.exists(path.join(runtimeResources, entry)), false);
      }
      for (const file of bundleOnlyFiles) {
        assert.equal(
          yield* fs.readFileString(path.join(buildResources, file)),
          `contents of ${file}`,
        );
      }
    }).pipe(Effect.scoped),
  );

  it.effect("fails when either required repository notice is missing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "synara-runtime-resources-" });
      const buildResources = path.join(root, "resources");
      yield* fs.makeDirectory(buildResources);
      for (const notice of notices) {
        yield* fs.writeFileString(path.join(buildResources, notice), "stale staged notice");
      }

      for (const missing of notices) {
        const repositoryRoot = path.join(root, `repository-without-${missing}`);
        const runtimeResources = path.join(root, `runtime-without-${missing}`);
        yield* fs.makeDirectory(repositoryRoot);
        for (const notice of notices.filter((name) => name !== missing)) {
          yield* fs.writeFileString(path.join(repositoryRoot, notice), `full text of ${notice}`);
        }

        const error = yield* Effect.flip(
          stageDesktopRuntimeResources(buildResources, runtimeResources, repositoryRoot),
        );
        assert.equal(error.reason._tag, "NotFound");
        assert.include(error.message, path.join(repositoryRoot, missing));
      }
    }).pipe(Effect.scoped),
  );
});
