// FILE: linuxAppIcon.test.ts
// Purpose: Guards the Linux icon-theme writer: desktop-entry icon resolution across XDG
//          directories, the declared size set, and leaving unchanged artwork alone.

import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  LINUX_APP_ICON_SIZES,
  desktopEntryIconName,
  desktopExecArgument,
  linuxDataHome,
  persistLinuxAppIcon,
  resolveLinuxDesktopIconName,
  syncLinuxAppImageDesktopEntry,
} from "./linuxAppIcon";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    FS.rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(): string {
  const directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "synara-linux-icon-"));
  temporaryDirectories.push(directory);
  return directory;
}

function desktopEntry(iconLine: string): string {
  // Mirrors the installed Remote entry: the icon belongs to the desktop entry group, while the
  // trailing Uninstall action carries the trash icon.
  return `[Desktop Entry]\nType=Application\nName=Synara Remote\n${iconLine}\n[Desktop Action Uninstall]\nName=Move to Trash\nIcon=user-trash\n`;
}

function writeDesktopEntry(directory: string, fileName: string, contents: string): void {
  const applications = Path.join(directory, "applications");
  FS.mkdirSync(applications, { recursive: true });
  FS.writeFileSync(Path.join(applications, fileName), contents, "utf8");
}

describe("desktopEntryIconName", () => {
  it("reads the icon name of the desktop entry group only", () => {
    expect(desktopEntryIconName(desktopEntry("Icon=synara-remote"))).toBe("synara-remote");
    expect(desktopEntryIconName(desktopEntry("Icon= synara-remote "))).toBe("synara-remote");
    expect(desktopEntryIconName(desktopEntry("Icon=synara-remote").replace(/\n/g, "\r\n"))).toBe(
      "synara-remote",
    );
  });

  it("gives up when the entry has no theme name to cover", () => {
    // An absolute path is a private file, and a relative one is not a theme lookup name.
    expect(desktopEntryIconName(desktopEntry("Icon=/home/gabriel/.icons/synara.png"))).toBeNull();
    expect(desktopEntryIconName(desktopEntry("Icon=./synara.png"))).toBeNull();
    expect(desktopEntryIconName(desktopEntry("Icon=icons/synara"))).toBeNull();
    expect(desktopEntryIconName(desktopEntry("Name=Synara Remote"))).toBeNull();
  });
});

describe("resolveLinuxDesktopIconName", () => {
  it("prefers the data home over the data dirs", () => {
    const dataHome = temporaryDirectory();
    const dataDir = temporaryDirectory();
    const remoteFile = "synara-remote.desktop";
    writeDesktopEntry(dataDir, remoteFile, desktopEntry("Icon=synara-remote"));
    const env = { XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: `/nonexistent:${dataDir}` };
    const homeDir = temporaryDirectory();

    expect(
      resolveLinuxDesktopIconName({
        env,
        homeDir,
        flavor: "remote",
      }),
    ).toBe("synara-remote");

    writeDesktopEntry(dataHome, remoteFile, desktopEntry("Icon=synara-remote-custom"));
    expect(
      resolveLinuxDesktopIconName({
        env,
        homeDir,
        flavor: "remote",
      }),
    ).toBeNull();
  });

  it("keeps the entry it finds first authoritative", () => {
    const dataHome = temporaryDirectory();
    const dataDir = temporaryDirectory();
    const stableFile = "synara.desktop";
    writeDesktopEntry(dataHome, stableFile, desktopEntry("Icon=/tmp/custom.png"));
    writeDesktopEntry(dataDir, stableFile, desktopEntry("Icon=synara"));

    expect(
      resolveLinuxDesktopIconName({
        env: { XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: dataDir },
        homeDir: temporaryDirectory(),
        flavor: "production",
      }),
    ).toBeNull();
  });

  it("keeps installed flavor icons isolated, including a customized entry naming another app", () => {
    const dataHome = temporaryDirectory();
    const dataDir = temporaryDirectory();
    const env = { XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: dataDir };
    const homeDir = temporaryDirectory();
    const flavors = [
      ["production", "synara"],
      ["remote", "synara-remote"],
      ["canary", "synara-canary"],
      ["cua", "synara-cua"],
    ] as const;
    for (const [, iconName] of flavors) {
      writeDesktopEntry(dataHome, `${iconName}.desktop`, desktopEntry(`Icon=${iconName}`));
    }
    for (const [flavor, iconName] of flavors) {
      const resolved = resolveLinuxDesktopIconName({ env, homeDir, flavor });
      expect(resolved).toBe(iconName);
      if (resolved) {
        persistLinuxAppIcon({
          dataHome,
          iconName: resolved,
          renderPng: () => Buffer.from(flavor),
        });
      }
    }
    for (const [flavor, iconName] of flavors) {
      expect(
        FS.readFileSync(
          Path.join(dataHome, "icons/hicolor/256x256/apps", `${iconName}.png`),
          "utf8",
        ),
      ).toBe(flavor);
    }
    for (const sharedIcon of ["synara", "synara-remote", "firefox"]) {
      writeDesktopEntry(dataHome, "synara-canary.desktop", desktopEntry(`Icon=${sharedIcon}`));
      expect(resolveLinuxDesktopIconName({ env, homeDir, flavor: "canary" })).toBeNull();
    }
  });

  it("finds no icon without an installed entry, which is the case for source runs", () => {
    expect(
      resolveLinuxDesktopIconName({
        env: { XDG_DATA_DIRS: temporaryDirectory() },
        homeDir: temporaryDirectory(),
        flavor: "production",
      }),
    ).toBeNull();
  });

  it("ignores relative data dirs", () => {
    const dataHome = temporaryDirectory();
    expect(
      resolveLinuxDesktopIconName({
        env: { XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: "../../etc:relative/share" },
        homeDir: temporaryDirectory(),
        flavor: "production",
      }),
    ).toBeNull();
  });
});

describe("linuxDataHome", () => {
  it("uses an absolute XDG_DATA_HOME and ignores a relative one", () => {
    expect(linuxDataHome({ XDG_DATA_HOME: "/data/home" }, "/home/gabriel")).toBe("/data/home");
    expect(linuxDataHome({ XDG_DATA_HOME: "crumbs" }, "/home/gabriel")).toBe(
      "/home/gabriel/.local/share",
    );
    expect(linuxDataHome({}, "/home/gabriel")).toBe("/home/gabriel/.local/share");
  });
});

describe("persistLinuxAppIcon", () => {
  const iconPathFor = (dataHome: string, size: number, iconName = "synara-remote") =>
    Path.join(dataHome, "icons", "hicolor", `${size}x${size}`, "apps", `${iconName}.png`);

  it("writes every declared size under the entry's own icon name", () => {
    const dataHome = temporaryDirectory();
    const changed = persistLinuxAppIcon({
      dataHome,
      iconName: "synara-remote",
      renderPng: (size) => Buffer.from(`png-${size}`),
    });

    expect(changed).toBe(true);
    for (const size of LINUX_APP_ICON_SIZES) {
      expect(FS.readFileSync(iconPathFor(dataHome, size), "utf8")).toBe(`png-${size}`);
    }
    expect(FS.readdirSync(Path.dirname(iconPathFor(dataHome, 256)))).toEqual(["synara-remote.png"]);
  });

  it("leaves unchanged artwork alone so icon caches are not invalidated", () => {
    const dataHome = temporaryDirectory();
    const renderPng = (size: number) => Buffer.from(`png-${size}`);

    expect(persistLinuxAppIcon({ dataHome, iconName: "synara-remote", renderPng })).toBe(true);
    expect(persistLinuxAppIcon({ dataHome, iconName: "synara-remote", renderPng })).toBe(false);

    expect(
      persistLinuxAppIcon({
        dataHome,
        iconName: "synara-remote",
        renderPng: (size) => Buffer.from(`next-${size}`),
      }),
    ).toBe(true);
    expect(FS.readFileSync(iconPathFor(dataHome, 512), "utf8")).toBe("next-512");
  });

  it("refuses an icon name that would escape the apps directory", () => {
    const dataHome = temporaryDirectory();
    expect(() =>
      persistLinuxAppIcon({
        dataHome,
        iconName: "../../../startup/evil",
        renderPng: (size) => Buffer.from(`png-${size}`),
      }),
    ).toThrow(/unsafe name/);
    expect(FS.existsSync(Path.join(dataHome, "icons"))).toBe(false);
  });
});

describe("syncLinuxAppImageDesktopEntry", () => {
  function launchedAppImage(fileName = "Synara-1.7.0-x86_64.AppImage") {
    const downloads = temporaryDirectory();
    const appImage = Path.join(downloads, fileName);
    FS.writeFileSync(appImage, "");
    const appDir = temporaryDirectory();
    const dataHome = temporaryDirectory();
    const dataDir = temporaryDirectory();
    return {
      appImage,
      dataHome,
      dataDir,
      homeDir: temporaryDirectory(),
      execPath: Path.join(appDir, "synara"),
      env: { APPIMAGE: appImage, APPDIR: appDir, XDG_DATA_HOME: dataHome, XDG_DATA_DIRS: dataDir },
    };
  }

  const entryPath = (dataHome: string, name: string) =>
    Path.join(dataHome, "applications", `${name}.desktop`);

  it("gives a directly launched AppImage a hidden entry the icon sync then owns", () => {
    const launch = launchedAppImage();
    const result = syncLinuxAppImageDesktopEntry({ ...launch, flavor: "production" });

    expect(result).toEqual({ status: "written", path: entryPath(launch.dataHome, "synara") });
    const contents = FS.readFileSync(entryPath(launch.dataHome, "synara"), "utf8");
    expect(contents).toContain("[Desktop Entry]\nType=Application\nName=Synara\n");
    expect(contents).toContain(`Exec="${launch.appImage}" %U\n`);
    expect(contents).toContain("Icon=synara\nStartupWMClass=synara\n");
    expect(contents).toContain("NoDisplay=true\n");
    expect(
      resolveLinuxDesktopIconName({
        env: launch.env,
        homeDir: launch.homeDir,
        flavor: "production",
      }),
    ).toBe("synara");

    expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor: "production" }).status).toBe(
      "unchanged",
    );
  });

  it("follows the AppImage when it moves, as after an update", () => {
    const launch = launchedAppImage();
    syncLinuxAppImageDesktopEntry({ ...launch, flavor: "production" });
    const moved = Path.join(Path.dirname(launch.appImage), "Synara-1.7.1-x86_64.AppImage");
    FS.renameSync(launch.appImage, moved);

    const result = syncLinuxAppImageDesktopEntry({
      ...launch,
      env: { ...launch.env, APPIMAGE: moved },
      flavor: "production",
    });

    expect(result.status).toBe("written");
    expect(FS.readFileSync(entryPath(launch.dataHome, "synara"), "utf8")).toContain(
      `Exec="${moved}" %U\n`,
    );
  });

  it("keeps each flavor in its own entry", () => {
    const launch = launchedAppImage();
    const flavors = [
      ["production", "synara", "Synara"],
      ["remote", "synara-remote", "Synara Remote"],
    ] as const;
    for (const [flavor] of flavors) {
      expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor }).status).toBe("written");
    }
    expect(FS.readdirSync(Path.join(launch.dataHome, "applications")).toSorted()).toEqual([
      "synara-remote.desktop",
      "synara.desktop",
    ]);
    for (const [, name, displayName] of flavors) {
      const contents = FS.readFileSync(entryPath(launch.dataHome, name), "utf8");
      expect(contents).toContain(`Name=${displayName}\n`);
      expect(contents).toContain(`Icon=${name}\nStartupWMClass=${name}\n`);
    }
  });

  it("does nothing outside a running AppImage", () => {
    const launch = launchedAppImage();
    const cases = [
      { ...launch, env: { ...launch.env, APPIMAGE: undefined } },
      { ...launch, env: { ...launch.env, APPDIR: undefined } },
      { ...launch, env: { ...launch.env, APPIMAGE: "relative/Synara.AppImage" } },
      // An APPIMAGE inherited from another AppImage while Synara runs from elsewhere.
      { ...launch, execPath: "/opt/Synara/synara" },
      { ...launch, env: { ...launch.env, APPIMAGE: `${launch.appImage}.missing` } },
    ];
    for (const input of cases) {
      expect(syncLinuxAppImageDesktopEntry({ ...input, flavor: "production" })).toEqual({
        status: "skipped",
        reason: "not-appimage",
      });
    }
    expect(FS.existsSync(Path.join(launch.dataHome, "applications"))).toBe(false);
  });

  it("never replaces an entry it did not write", () => {
    const launch = launchedAppImage();
    const userEntry = desktopEntry("Icon=synara");
    writeDesktopEntry(launch.dataHome, "synara.desktop", userEntry);

    expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor: "production" })).toEqual({
      status: "skipped",
      reason: "foreign-entry",
    });
    expect(FS.readFileSync(entryPath(launch.dataHome, "synara"), "utf8")).toBe(userEntry);
  });

  it("steps aside, removing only its own entry, for an integrated or system entry", () => {
    const integrated = launchedAppImage();
    syncLinuxAppImageDesktopEntry({ ...integrated, flavor: "production" });
    // AppImage integrators rename the entry but keep the packaged StartupWMClass.
    const integratorEntry = `[Desktop Entry]\nType=Application\nName=Synara\nIcon=/home/u/.local/share/icons/synara.png\nStartupWMClass=synara\n`;
    writeDesktopEntry(integrated.dataHome, "gearlever_synara_8f3a1c.desktop", integratorEntry);
    writeDesktopEntry(
      integrated.dataHome,
      "synara-beta.desktop",
      desktopEntry("StartupWMClass=synara-beta"),
    );

    expect(syncLinuxAppImageDesktopEntry({ ...integrated, flavor: "production" })).toEqual({
      status: "removed",
      path: entryPath(integrated.dataHome, "synara"),
    });
    expect(FS.readdirSync(Path.join(integrated.dataHome, "applications")).toSorted()).toEqual([
      "gearlever_synara_8f3a1c.desktop",
      "synara-beta.desktop",
    ]);
    expect(syncLinuxAppImageDesktopEntry({ ...integrated, flavor: "production" })).toEqual({
      status: "skipped",
      reason: "foreign-entry",
    });

    const system = launchedAppImage();
    writeDesktopEntry(system.dataDir, "synara-remote.desktop", desktopEntry("Icon=synara-remote"));
    expect(syncLinuxAppImageDesktopEntry({ ...system, flavor: "remote" })).toEqual({
      status: "skipped",
      reason: "foreign-entry",
    });
    expect(syncLinuxAppImageDesktopEntry({ ...system, flavor: "production" }).status).toBe(
      "written",
    );
  });

  it("honors the AppImageKit desktop-integration opt-out", () => {
    const launch = launchedAppImage();
    syncLinuxAppImageDesktopEntry({ ...launch, flavor: "remote" });
    const optOut = Path.join(launch.dataHome, "appimagekit", "no_desktopintegration");
    FS.mkdirSync(Path.dirname(optOut), { recursive: true });
    FS.writeFileSync(optOut, "");

    expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor: "remote" })).toEqual({
      status: "removed",
      path: entryPath(launch.dataHome, "synara-remote"),
    });
    expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor: "remote" })).toEqual({
      status: "skipped",
      reason: "opted-out",
    });
  });

  it("refuses an AppImage path that would break the entry onto a new line", () => {
    const launch = launchedAppImage("Synara\nExec=evil.AppImage");
    expect(syncLinuxAppImageDesktopEntry({ ...launch, flavor: "production" })).toEqual({
      status: "skipped",
      reason: "unsafe-path",
    });
  });
});

describe("desktopExecArgument", () => {
  it("quotes reserved characters and escapes percent signs", () => {
    expect(desktopExecArgument("/home/u/My Apps/Synara.AppImage")).toBe(
      '"/home/u/My Apps/Synara.AppImage"',
    );
    // Exec quoting escapes `"`, backquote, `$` and `\`; the value escape then doubles each `\`.
    expect(desktopExecArgument('/a"b`c$d\\e')).toBe('"/a\\\\"b\\\\`c\\\\$d\\\\\\\\e"');
    expect(desktopExecArgument("/apps/100%/Synara.AppImage")).toBe('"/apps/100%%/Synara.AppImage"');
  });
});
