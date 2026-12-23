import { expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { APP_SETTINGS_STORAGE_KEY } from "~/appSettingsStorage";
import { LOCAL_STORAGE_CHANGE_EVENT } from "~/localStorageChange";
import { i18n, initializeI18n, useTranslation } from "~/i18n";

function Label() {
  const { t } = useTranslation();
  return <p>{t("settings:general_newChats")}</p>;
}

it("switches the rendered language when the setting changes and back to English", async () => {
  const choose = (language: string) => {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ language }));
    window.dispatchEvent(
      new CustomEvent(LOCAL_STORAGE_CHANGE_EVENT, { detail: { key: APP_SETTINGS_STORAGE_KEY } }),
    );
  };
  localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify({ language: "en" }));
  await initializeI18n();
  const screen = await render(<Label />);
  try {
    expect(screen.container.textContent).toBe("New chats");
    choose("de");
    await vi.waitFor(() => expect(document.documentElement.lang).toBe("de"));
    expect(screen.container.textContent).not.toBe("New chats");
    choose("en");
    await vi.waitFor(() => expect(screen.container.textContent).toBe("New chats"));
  } finally {
    await screen.unmount();
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    await i18n.changeLanguage("en");
  }
});
