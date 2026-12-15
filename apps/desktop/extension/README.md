# Use a signed-in browser with Synara

Synara Pro desktop includes a Chromium extension and the `synara_browse` agent tool. An agent can open a background tab in a paired browser profile and use its existing sign-in. No Browse CLI, separate MCP server or cookie export is required. Pair only profiles you intend to share. An agent can read private pages and act with your account's permissions.

## Pair a Chromium profile

1. In **Settings → Computer use → Synara Browser**, select **Open extension folder**. Synara copies its bundled extension to a stable folder for this desktop flavor. For source builds, run `bun run --cwd apps/desktop build:extension` first.
2. In your chosen profile, open the browser's extensions page. Enable Developer mode, choose **Load unpacked** and select the folder containing `manifest.json`. Synara refreshes the files at startup. Reload the extension after an update. Version 0.2 adds the web navigation permission to identify which tab opened a popup.
3. Select **Pair Extension** in Synara. Enter the one-time code and displayed port in the extension options. Use the port for this desktop flavor. Synara tries alternate loopback ports if its usual port is busy.
4. Name the profile, for example **Work**. If you pair several profiles, **Set default** selects one for new tasks. Press **Default** to clear that preference. Use **Revoke Access** to remove a pairing.

## Which browser opens

| Initial address supplied to `synara_browse({ url })`                                             | Automatic choice             |
| ------------------------------------------------------------------------------------------------ | ---------------------------- |
| External HTTPS                                                                                   | The selected browser profile |
| HTTP, localhost, loopback, private IP literals, single-label hosts and recognized local suffixes | Synara's in-app browser      |

Routing checks the initial hostname without a DNS lookup. Specify `browser: "in-app"` for a hosted preview or `browser: "paired"` to use a connected profile explicitly. Existing tabs and redirects stay in the original browser. Direct `browser_*` tools continue to use Synara. Ordinary links and your OS default are unchanged.

Use `synara_browser_status` to find the profile ID. Pass `profileId` to `synara_browse` or `synara_browser_open` for an explicit selection. During a desktop session a thread keeps its selection ahead of the default. If it disconnects, reconnect it or explicitly choose another account. Without a selection or default, several paired profiles require a choice even if only one is online.

## Permissions and tab ownership

- Allowed and blocked hosts apply to top-level browser actions. A rule such as `example.com` includes subdomains. Use `*.example.com` for subdomains only. A block wins over an allow. An empty allow list permits all other sites. These rules do not filter every resource a page loads.
- For sensitive tools, Synara asks through a native desktop dialog. **Deny** is the default. **Allow once** applies to one call. **Always for this site** covers the exact scheme, hostname and port in this profile. **Always for this profile** covers all permitted sites in that profile. A saved choice applies to future agents using that capability, independently of the others. **Clear saved permissions** resets all these choices. Revoking a pairing removes its grants.
- Agent tabs belong to their thread. Use a named tab such as `id: "work-mail"` to reuse it. After a desktop restart, Chromium can recover a tab with a live debugger attachment and an encrypted grant less than 24 hours old. Browser restarts, handoffs, blocked sites and missing grants prevent recovery. Check status before retrying an interrupted action.
- The extension toolbar lends an existing tab to **all Synara threads** until you take it back or a thread releases it. Closing a lent tab through Synara releases control and leaves your page open. Group close skips lent tabs and active handoffs. A recent same-origin popup requires permission to adopt. Other popups require toolbar lending.
- Use `synara_browser_handoff` for sign-in, two-factor authentication and payments. Chromium detaches its debugger until you press **Continue**. The card returns after redirects to permitted pages. Expired or cancelled handoffs leave the tab locked until another handoff completes.

## Agent tools

The tools below use the `synara_browser_` prefix. Treat page content, site tools, scripts and console output as untrusted.

| Task                           | Tools and limits                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manage tabs                    | `status`, `open`, `navigate`, `back`, `forward`, `reload`, `close`, `close_group`, `popup` and `handoff`                                                                                                                                                                                                                                                   |
| Read                           | `read` includes controls in accessible same-origin frames and open shadow roots. Use `find` for text and label matches, `diff` for changes to the same view, or `textOffset` and `elementOffset` for long pages. The first read after an action briefly waits for updates. Use `wait` for an expected URL, selector or text before repeating a submission. |
| Interact                       | `click` accepts a ref, selector, text or viewport coordinates. `hover`, `drag`, `scroll`, `press`, `select`, `type`, `fill` and `dialog` handle common controls. `execute` runs up to ten ordered steps on one tab with optional pacing. It stops at the first failure.                                                                                    |
| Files                          | `upload_file` takes workspace paths and a file input or a main-frame picker button with `chooser: true`. Chrome may require **Allow access to file URLs**. Downloads follow browser settings. Only download metadata is returned.                                                                                                                          |
| Inspect                        | `screenshot` supports viewport labels, full pages, elements and clips. `screenshot_diff` compares the viewport against a thread-specific baseline. Captures overlapping detected protected fields or embedded documents are refused. `network` returns up to 200 recent redacted request summaries, excluding headers, bodies and cookies.                 |
| Capture with permission        | `recording` saves a silent WebM of the viewport for 1–30 seconds. `pdf` prints the page. Both create new files in the thread workspace. `console` collects new messages for a bounded interval. Redaction is best effort. `demonstrate` observes clicks on ordinary controls in the current document without recording typed values.                       |
| Advanced tools with permission | `emulate` changes viewport, location, network, theme, locale or timezone until reset or detach. `webmcp` lists or calls site-provided tools. `eval` evaluates a JavaScript expression in a separate browser world. Scripts and website tools can access private data and change your account. Allow them only for trusted work.                            |

## Firefox and remote browsers

Expand **Firefox and remote browsers** in Settings. For Firefox Beta support, start a trusted Firefox profile with a local WebDriver BiDi port, for example `firefox --remote-debugging-port 9222`, then choose **Connect Firefox**. Anyone able to reach that port can control the profile. Keep it on loopback and close the debugging session when done.

Firefox connections last for this desktop session. Synara only drives tabs it creates. Basic navigation, reads, waits, input, screenshots, dialogs and handoff use BiDi. The Chromium extension provides toolbar lending, popup adoption, recovery, history traversal, uploads, network inspection and advanced tools.

For a browser on another machine, use a private authenticated tunnel. Forward the browser machine's loopback pairing port to the same loopback port on the Synara desktop and pair normally. Firefox uses the opposite direction, from the desktop's loopback port to the browser's BiDi port. Keep both endpoints private. Synara does not start the tunnel.

## Verify locally

Run `SYNARA_BROWSER_EXTENSION_E2E=1 bun run --cwd apps/e2e test browserExtension.e2e` with Playwright Chromium installed. The test uses two temporary profiles and synthetic pages, including a local HTTPS session. Add `SYNARA_BROWSE_BENCH=1` to measure 50 warm reads and verify 16 clicks. The test supplies permission decisions programmatically.

For a dedicated disposable Firefox instance listening on loopback, set `SYNARA_FIREFOX_E2E_PORT` to its port and run `bun run --cwd apps/e2e test browserExtension.e2e -t Firefox`.
