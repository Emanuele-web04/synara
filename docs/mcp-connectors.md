# Connectors

Connectors let agents in Synara use remote MCP servers such as Supabase, Linear, or Notion,
loopback HTTP servers, and local stdio commands. Add them in **Settings → Connectors** or ask
in a chat; new chats receive their tools after approval and any required sign-in.
Connectors are available in every build from current source, including Stable, with RPCs, OAuth
callbacks and proxy routes. Each app reads only its own saved connectors; credentials are never
copied between apps. Published builds gain these additions only after updating.

One sign-in covers every provider account configured in Synara on this machine, such as all
Claude accounts, Codex, and OpenCode, because the tokens live in Synara's own store rather than
in any provider's configuration. This is separate from Claude Code's own claude.ai connectors and
per-account MCP configuration, which stay per account. Each machine signs in separately, because
the store belongs to one Synara home.

This is the opposite direction of [External MCP](./external-mcp.md), which lets outside agents
call into Synara.

## How it works

| Step     | What happens                                                                                                                                                                                                                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Connect  | The server sends an unauthenticated MCP `initialize` to the connector URL. A valid JSON-RPC initialize result means no sign-in is needed. Existing OAuth connections retain their credentials if initialization is public. A 401 starts OAuth.                                                           |
| Sign-in  | The MCP SDK's OAuth client discovers the protected-resource and authorization-server metadata, registers Synara with Dynamic Client Registration, and builds a PKCE (S256) authorization URL with a single-use `state` and the RFC 8707 `resource`. The web app opens it in the default browser.         |
| Callback | The browser returns to `GET /oauth/mcp/callback` on Synara's loopback port. The `state` is the only authority (the browser carries no Synara session); it expires after ten minutes. The code is exchanged for tokens.                                                                                   |
| Storage  | All connectors and their tokens are one entry (`mcp-connectors`) in the server secret store: a `0600` file under the Synara home. Tokens never reach the web app or provider processes.                                                                                                                  |
| Sessions | Connected connectors are published to the agent gateway. Each new provider session gets one MCP server per connector, named `<slug>_connector`, pointing at `/mcp/connectors/<id>` on the gateway and authenticated with the session's gateway bearer.                                                   |
| Calls    | The proxy checks the bearer, attaches the connector's access token, and forwards the exchange through the origin-pinned outbound client. SSE answers are collapsed to their JSON-RPC response. A 401 triggers one refresh and one retry; a rejected refresh grant marks the connector **needs sign-in**. |

The `_connector` suffix reduces accidental overlap with user-configured MCP servers. Codex
deep-merges same-named tables, so Synara reads its effective configuration and omits a connector
whose name is already present rather than altering the user's server. If that configuration
cannot be checked, connectors are omitted for that session. Names never start with `synara`,
which tool policy treats as trusted.

## Provider coverage

| Provider                                          | Connectors                                                                               |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Claude                                            | Yes, as SDK `mcpServers` HTTP entries                                                    |
| Codex                                             | Yes, in the per-thread config only (re-sent on every credential renewal)                 |
| OpenCode                                          | Yes, through `mcp.add` on the managed server; a connector that fails to start is skipped |
| Cursor, Grok, Droid, Oh My Pi, Antigravity, Devin | HTTP when advertised by the agent, otherwise Synara's session-aware stdio proxy          |
| Pi                                                | No                                                                                       |

Running sessions keep the connector set they started with. A disconnected connector answers its
remaining calls with a JSON-RPC error.

Third-party tool calls follow each provider's normal approval flow. Codex still cancels MCP
elicitation requests other than tool approvals.

## Catalog

The presets live in `packages/shared/src/mcpConnectors.ts`. Each one was checked against the live
server: it either answers anonymously (Hugging Face, Exa) or accepts dynamic registration from an
unknown client. Vercel documents that it admits only clients it has reviewed, yet a full sign-in
from Synara succeeded on 2026-10-14; its consent page names Synara "An MCP client" until Vercel
approves it through its [client review form](https://forms.gle/FQ3nYPbovoHvbfmz9). Todoist
(`ai.todoist.net/mcp`) accepted a test registration from Synara on 2026-10-14. Slack registers no
clients, so its preset asks for the user's own Slack app (client ID and secret) and shows the
redirect URL to paste into it. Vendors that refuse registration (Figma) or require a
pre-registered OAuth app (GitHub, Asana, HubSpot) are left out; their custom URLs fail with an
explanation instead.

## Web search with Exa

Exa (`mcp.exa.ai/mcp`) is a preset with its own switch at the top of Settings → Connectors. It is off
until the user turns it on, and needs no account at Exa's free rate limit.

- `synara_web_search` is in every chat for agents without their own web search. While Exa is off it
  sends nothing to Exa: it shows a **Turn on** card in the chat and waits up to 45 seconds, then the
  search continues in the same turn. Once any request is answered, or the switch is turned off, Synara does not ask again; the
  switch still works.
- New chats also get Exa's own tools (`exa_connector`), including page fetching.
- **Change access** offers sign-in (OAuth through `mcp.exa.ai/mcp?login`) and an API key (sent as
  `x-api-key`) for higher limits and `agent_run`. Synara verifies a key through Exa’s [team endpoint](https://exa.ai/docs/websets/api/teams/get-team-info) before replacing saved access. A failed check leaves the previous credentials intact. The team response is discarded. The key is stored with the connectors and, like
  OAuth tokens, is never sent back to the web app or to provider processes.
- Exa's privacy policy says it trains models on queries, so the card and the switch say so and link
  to it. Excluding queries needs Exa's Zero Data Retention on a paid team. The tool tells agents not
  to send secrets, private code, or personal details.
- Synara checks every tool call to `exa.ai` before sending it, and refuses it when it recognizes a
  password, key or token, an email address, a phone number, a card or bank account number, a path
  with the user's account name, or a block of code. The agent gets the reason and can search again
  without it. The check matches patterns: names, client or project details, and short code snippets
  can still get through. Exa servers run locally as a command are not checked.
- Turning Exa off deletes its key or sign-in.
- Exa accepts any key while connecting, so a wrong key only fails when a tool is called.

## Catalog shelves

Each preset sits on one shelf (`category`: Popular, Developer tools, or Productivity), which is
how Settings → Connectors groups the catalog under its search field.

Convex's hosted server (`mcp.convex.dev`) only guides setup and scaling; its deployment tools run
in the local `npx convex mcp start` server, which can be added as a stdio connector. WorkOS has no Simple
Icons mark, so its icon is the site favicon.

Custom URLs must be public `https://` endpoints without credentials, or `http://` on
`localhost`, `127.0.0.0/8`, or `[::1]`. The outbound client pins loopback DNS resolutions
and refuses redirects out of the selected origin. Public plain HTTP remains rejected.

## Add from chat and import

- `synara_list_mcp_connectors` lists transport, status, supported providers and URL origin
  or command. URL paths/queries are omitted because they can contain credentials.
- `synara_add_mcp_connector` accepts a preset, a named URL, or a named command with an
  argument array and optional `cwd`/`env`. It saves an inert proposal and shows a card.
- `synara_remove_mcp_connector` also creates a proposal. Removal needs UI confirmation.
- `synara_import_mcp_servers` discovers Claude Code user/current-project entries in
  `~/.claude.json`, `~/.codex/config.toml`, the workspace `.mcp.json`, and Claude Desktop's
  platform config. Each candidate gets a card; only the entries the user accepts are added.
  Disabled entries are skipped. Custom HTTP headers, environment-backed HTTP credentials,
  and unsupported configurations are reported as skipped, without exposing their values.
  Environment values are imported literally; provider-specific variable interpolation is not applied.

Only the owning computer's authenticated UI can resolve a proposal. MCP tools cannot approve
one, even in full-access sessions. Choose **Review connection** to see the exact expanded
command, argument array, working directory and environment keys before **Approve connector**
becomes available; values stay hidden. Pending proposals and connector
environment values are stored only in the existing secret-store document. Approval of an HTTP
connector opens its OAuth authorization URL in the browser if sign-in is required.

Saved connectors show their app icon when recognized (including Paper's official app artwork),
name and connection status. A **Custom** badge identifies connectors outside the built-in catalog.
**Connection details** expands the configuration and supported providers without putting command
paths on the main card. Remote custom servers retain the existing site-favicon fallback.

## Local servers

Use **Add local server** for a URL such as `http://127.0.0.1:29979/mcp`, or command
`~/.paper/bin/paper` with arguments `["mcp"]`. `~` expands in the command, arguments and
working directory; commands are not interpreted as shell strings. Relative working directories
are resolved against the proposing chat's workspace, or the home directory in Settings.

An unavailable local connector stays saved as **Not running** and is omitted from new provider
sessions. HTTP health is checked in the background; unavailable stdio servers are retried.
Stdio commands run through the shared platform process boundary with a single shared upstream
subprocess per connector (restarted if command, arguments, working directory, or environment
change) and separate logical MCP sessions per provider bearer, with isolated request IDs,
bounded initialization, per-request cancellation, and owned process-tree cleanup once the last
logical session closes or the connector is removed.
Ambient Synara credentials and provider API keys are stripped; explicitly configured environment
values reach only the local MCP subprocess. Removal closes its processes before reporting success.

Running chats keep their current connector set: newly added connectors are **available in new
threads**. Gateway forwarding supports request/response MCP calls; server-initiated sampling,
elicitation and standalone notification streams are not supported. Session revocation is swept
in the background, while explicit disconnect and stdio-client shutdown close sessions directly.

## Paired devices

Synara Remote 1.0.6-remote.12 and later let authenticated paired clients read the
connector list for the computer running their chat. iPhone and iPad build 0.1
(136) and later use it for @ suggestions, filtered to connected services and
supported providers. Older desktop hosts can return an empty list.

Connections belong to that computer’s app data home. A service connected on the
Mini is not automatically connected on the MacBook or in another Synara flavor.
Connect it in Settings → Connectors on the execution computer, then start a new
chat so the provider receives its tools.

The paired view includes names, status and URL origins only; URL credentials,
paths and queries are removed; stdio entries are withheld.

When the computer's sign-in redirect URL is loopback, whatever the bind, a paired
device may also manage remote connectors: approve a proposal, add one from the
catalog or by a URL it enters, reconnect one by its id, and disconnect one. It
signs in on the device and relays the loopback redirect it catches, whose
single-use `state` is the only authority. A sign-in link that would reveal the
path or query of a URL saved on the computer is refused, so that connector is
finished in Settings → Connectors. Adding, approving or removing a stdio
connector and listing proposals remain local-owner operations. No connector
token is transferred to the phone.

## Vercel sign-in renewal

Vercel requires the OAuth `offline_access` scope to issue a refresh token.
Synara includes it when connecting to `https://mcp.vercel.com`, preserving the
scopes the server requested. The grant stays on the execution computer and uses
the existing refresh path after token expiry or a desktop restart. Other
connectors keep their existing scope selection.

Older Vercel grants with only `openid` have no refresh token and need one new
sign-in after this fix is installed. The user chooses project access in Vercel’s
consent page; Synara does not silently expand that project selection. A source
fix is not an upgrade to an already-issued grant.

See [Vercel’s scope reference](https://vercel.com/docs/sign-in-with-vercel/scopes-and-permissions).

## Limits

- Connecting from Settings needs a loopback-only instance, because the OAuth redirect targets
  this machine's loopback port. A paired device needs only that redirect URL to be loopback. The desktop picks a new port per launch, so every sign-in registers a fresh
  client.
- A user's own OAuth app (Slack) accepts only the redirect URL registered with it, and that URL
  carries the current port. After the desktop restarts, reconnecting fails until the app's
  redirect URL is updated to the one the connect dialog shows.
- The MCP 2026-07-28 revision prefers Client ID Metadata Documents over Dynamic Client
  Registration. Supporting it needs a hosted client metadata document on a Synara domain.
- Disconnecting invalidates pending sign-ins, deletes the tokens locally and attempts RFC 7009 revocation when the server
  advertises a revocation endpoint.
