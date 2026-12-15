# Use your signed-in Chromium profile with Synara

Synara Pro can open a background tab in a paired Chromium profile. The site sees the session you already use in that profile. You don’t need to install a CLI, configure another MCP server or import cookies into Synara. Agents can see page contents and act with your account’s permissions, so pair only profiles you intend to share.

## Pair once

1. Find the `browser-extension` folder in the desktop app’s resources. On macOS look in `Contents/Resources`. On Windows look in `resources`. For a read-only or temporary installation such as an AppImage, copy that folder to a permanent location and refresh the copy after updates. For a source build, run `bun run --cwd apps/desktop build:extension` and use `apps/desktop/dist-electron/browser-extension`.
2. In the chosen Chromium profile, open the extensions page, turn on Developer mode and select **Load unpacked**. Choose the folder containing `manifest.json`.
3. In Synara, open **Settings → Computer use → Synara Browser** and choose **Pair Extension**. Enter the one-time code and port in the extension options on the same computer. Use the port shown by this desktop flavor.
4. Check that the profile is connected. Use **Revoke Access** in the same settings to remove the pairing.

## Which browser opens

Agents start new web tasks with `synara_browse({ url })`. An external HTTPS address opens in the paired profile and returns a first read with control references. HTTP, loopback, private IPs, single-label hosts and local development names open in Synara. The choice uses the initial hostname, without a DNS lookup. For a hosted development preview, request the in-app browser explicitly.

Pass `browser: "paired"` or `browser: "in-app"` to choose explicitly. Each result names the tools to use with its tab ID. Existing tabs, redirects and retries stay in the same browser. If a site is blocked or a profile is disconnected, stop and resolve that issue. The in-app `browser_*` tools remain available independently.

With multiple connected profiles, use `synara_browser_status` and pass the chosen `profileId` to `synara_browser_open`. A tab opened with an `id` such as `work-mail` can be reused by that thread without navigating again. A site popup needs separate permission. The toolbar button lends an existing tab to **all Synara threads** until you take it back. Closing a lent tab through the tool releases control and leaves your page open.

## Stay in control

- For login, two-factor authentication or payment, the agent uses `synara_browser_handoff`. Complete the step yourself and press **Continue**. The debugger detaches during handoff. If a login redirects, the card returns on permitted pages. A cancelled or expired request leaves the agent locked out until you complete a new handoff.
- Set allowed and blocked hosts in Settings. A rule like `example.com` includes subdomains. Use `*.example.com` for subdomains only. Blocked hosts take priority. An empty allowed list permits all other hosts. The rules cover agent control of top-level pages, not every resource a page loads.
- Uploads are limited to files in the caller’s workspace. Chrome may require **Allow access to file URLs** for a file input. Downloads follow the profile’s normal browser settings. Tab download events can report filename, bytes and state without exposing a local path.
- The paired tools support navigation, pointer and keyboard actions, waits for a URL, text or selector, screenshots and request summaries. For long pages, advance `textOffset` and `elementOffset` by the lengths returned from `synara_browser_read` until neither result is truncated. Screenshot requests that overlap protected inputs or embedded documents are refused, including full-page captures. Use the in-app browser for scripted development tests. Arbitrary JavaScript in the signed-in profile, Firefox and remote pairing are unsupported.

## Verify locally

Run `SYNARA_BROWSER_EXTENSION_E2E=1 bun run --cwd apps/e2e test browserExtension.e2e` with Playwright Chromium installed. It creates an isolated profile and serves synthetic pages. Add `SYNARA_BROWSE_BENCH=1` for median and 95th-percentile gateway read times over 50 warm calls. This measures the local browser path without model or internet latency.
