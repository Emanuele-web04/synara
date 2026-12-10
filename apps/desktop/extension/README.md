# Synara Browser extension

From the repository root, run `bun run --cwd apps/desktop build:extension`. On the Chromium extensions page, enable Developer mode and load `apps/desktop/dist-browser-extension` unpacked.

In the Synara desktop app, open **Settings → Computer use → Synara Browser** and select **Pair Extension**. Enter the code and port in the extension’s options on the same computer. The code expires and can be used once. A paired profile appears in desktop Settings, where **Revoke Access** disconnects it and removes its saved pairing.

Each desktop flavor listens on its own port by default. Use the port shown by the app you are pairing.

When Synara hands a tab back to you, press **Continue** on the tab to let the agent resume. The agent’s browser actions remain paused while you have the tab.

Synara checks a tab’s current and loading addresses against the site policy before driving the tab.
