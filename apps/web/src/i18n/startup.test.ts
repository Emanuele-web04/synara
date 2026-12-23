import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = { lang: "en" };

function stubApp(settings: string | null, desktopBridge?: object) {
  vi.stubGlobal("localStorage", { getItem: () => settings });
  vi.stubGlobal("document", { documentElement: root });
  vi.stubGlobal("window", { addEventListener: () => {}, desktopBridge });
}

describe("language startup", () => {
  beforeEach(() => {
    vi.resetModules();
    root.lang = "en";
  });
  afterEach(() => {
    vi.doUnmock("./locale");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("loads the saved language before the app renders", async () => {
    stubApp('{"language":"it"}');
    const { i18n, initializeI18n } = await import("./index");
    await initializeI18n();
    expect(i18n.language).toBe("it");
    expect(root.lang).toBe("it");
  });

  it("uses the controller's OS language in a remote frame with English browser defaults", async () => {
    stubApp(null, { getSystemLanguages: () => [] });
    vi.stubGlobal("navigator", { languages: ["en-US"] });
    Object.assign(window, {
      frameElement: {
        synaraWorkspace: {
          controller: { presentation: { readSystemLanguages: () => ["es-BO", "en-US"] } },
        },
      },
    });
    const { i18n, initializeI18n } = await import("./index");
    await initializeI18n();
    expect(i18n.language).toBe("es-419");
    expect(root.lang).toBe("es-419");
  });

  it("still starts in English when the desktop cannot report its languages", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stubApp(null, {
      getSystemLanguages: () => {
        throw new Error("ipc unavailable");
      },
      setLanguagePreference: () => Promise.reject(new Error("ipc unavailable")),
    });
    const { i18n, initializeI18n } = await import("./index");
    await expect(initializeI18n()).resolves.toBeUndefined();
    expect(i18n.language).toBe("en");
    expect(warn).toHaveBeenCalled();
  });

  it("still starts in English when a catalog cannot be loaded", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.doMock("./locale", async (original) => ({
      ...(await original<typeof import("./locale")>()),
      loadUiCatalog: () => Promise.reject(new Error("offline")),
    }));
    stubApp('{"language":"it"}');
    const { i18n, initializeI18n } = await import("./index");
    await expect(initializeI18n()).resolves.toBeUndefined();
    expect(i18n.language).toBe("en");
  });
});
