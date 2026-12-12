# Synara Browser extension

From the repository root, run `bun run --cwd apps/desktop build:extension`. On the Chromium extensions page, enable Developer mode and load `apps/desktop/dist-browser-extension` unpacked.

In the Synara desktop app, open **Settings → Computer use → Synara Browser** and select **Pair Extension**. Enter the code and port in the extension’s options on the same computer. The code expires and can be used once. A paired profile appears in desktop Settings, where **Revoke Access** disconnects it and removes its saved pairing.

Each desktop flavor listens on its own port by default. Use the port shown by the app you are pairing.

When Synara hands a tab back to you, press **Continue** on the tab to let the agent resume. The agent’s browser actions remain paused while you have the tab.

Synara checks a tab’s current and loading addresses against the site policy before driving the tab.

Synara asks agents to prefer the paired profile for external HTTPS sites and the in-app browser for localhost and development previews. Explicit browser requests take priority. These are agent instructions. The tools never move a task to another browser automatically.

Site lists take hostnames such as `example.com` (including subdomains) or `*.example.com` (subdomains only), without a scheme, port or path. Leave the allowed list empty to allow all sites except blocked ones. Blocked sites always take priority. A rejected list leaves the previous rules in place.
