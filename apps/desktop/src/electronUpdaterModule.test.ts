import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("loads the actual CommonJS updater with its lazy autoUpdater export", () => {
  const loader = fileURLToPath(new URL("./electronUpdaterModule.ts", import.meta.url));
  const script = `
    const Module = require("node:module");
    const original = Module._load;
    Module._load = function (id, ...args) {
      if (id === "electron") return { app: {}, autoUpdater: {} };
      return original.call(this, id, ...args);
    };
    import(process.argv[1]).then(async ({ importElectronUpdater }) => {
      const updater = await importElectronUpdater();
      if (typeof Object.getOwnPropertyDescriptor(updater, "autoUpdater")?.get !== "function" ||
          typeof updater.BaseUpdater !== "function") process.exitCode = 1;
    }).catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  expect(() => execFileSync(process.execPath, ["-e", script, loader])).not.toThrow();
});
