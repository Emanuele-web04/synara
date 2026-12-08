# Product end-to-end suite

One command runs the whole product against a disposable local stack:

```sh
bun run --cwd apps/e2e test:product
```

Vitest prints the run's `Duration` at the end; measured runs are ~90–135s
depending on the machine and whether Vite's dependency cache is warm.

## What it boots

Each spec file gets its own stack on ephemeral ports. The fixture releases
acquired resources even when startup fails:

| Layer             | What runs                                                                                                         | Real?                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| Database          | `postgres:16-alpine` container, fresh per spec file, removed afterwards                                           | Real Postgres                  |
| Account API       | `createApp()` from `apps/api` with migrations against that database                                               | Real                           |
| Identity provider | `fakeWorkos` from `apps/api/src/testing`                                                                          | **Stubbed** (third party)      |
| Host server       | `apps/server/src/index.ts` in a temp `--home-dir`, `--dev-url` pointing at the web server                         | Real                           |
| Provider          | A deterministic Codex app-server peer (`src/product/fakeProvider.mjs`) configured as `providers.codex.binaryPath` | **Stubbed** (adapter boundary) |
| Web client        | Vite dev server serving `apps/web`, `VITE_WS_URL` pointed at the host                                             | Real client code               |

The provider stub replaces only the provider CLI process: orchestration,
persistence, the provider adapter, approvals, HTTP/WebSocket routes and the web
UI are the shipped application. The identity stub is the same one `apps/api`
uses in its own suite.

### What is not covered (labeled unverified)

- The production `vite build` bundle. Vite's production build is not exercised
  here; the suite serves the same client source through the dev server.
- The built `apps/server/dist` artifact and desktop/Electron packaging.
- Cloud relay, Cloudflare, and remote-host transports. The product stack is a
  single loopback host.

## Prerequisites

- `bun install` at the repository root.
- Docker (the suite starts a disposable Postgres). Or set `E2E_DATABASE_URL` to
  a database you own; it must be empty enough for the API migrations.
- Chromium for Playwright: `cd apps/e2e && bunx playwright install chromium`.

## Modes and knobs

| Variable            | Default              | Meaning                                                            |
| ------------------- | -------------------- | ------------------------------------------------------------------ |
| `E2E_HEADED`        | unset                | `1` launches Chromium headed; the default is headless and CI-safe. |
| `E2E_ARTIFACTS_DIR` | `apps/e2e/artifacts` | Root for failure artifacts.                                        |
| `E2E_DATABASE_URL`  | unset                | Reuse an existing Postgres instead of starting Docker.             |
| `BUN_BINARY`        | resolved from `PATH` | Bun used to run the host server and Vite.                          |

On failure, each test attempts to save `failure.png`, `page.html`, `console.log`
and a Playwright `trace.zip` under `artifacts/<spec-name>/`. Open a trace with
`bunx playwright show-trace artifacts/<spec-name>/trace.zip`.

## Critical paths

`src/product/chat.e2e.test.ts`:

1. Creates a thread and streams a provider reply.
2. Queues a follow-up while a turn is running, steers it into the live turn,
   then lets the remaining queued follow-up start the next turn.
3. Switches the model and asserts the next turn reaches the provider with it.
4. Toggles the thread sidebar off and on without losing the thread.
5. Surfaces a provider failure and verifies the next message recovers.

Each chat path also reads the host journal back over a second WebSocket session
(`orchestration.getSnapshot`) and asserts the persisted thread, messages, model,
and turn outcome. A write that is dropped or quarantined fails the spec even when
the UI streamed correctly. The sign-in path has no persistence assertion of its
own: account state belongs to the external identity provider and the host's
account file, not to a chat journal.

`src/product/signIn.e2e.test.ts`:

6. Signs in with an emailed one-time code through the real UI and keeps the
   session across a reload.

## Adding a spec

Create `src/product/<name>.e2e.test.ts`:

```ts
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchBrowser, openPage, openWorkspace } from "./browser";
import { startProductStack, type ProductStack } from "./stack";

let stack: ProductStack;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  stack = await startProductStack();
  browser = await launchBrowser();
});
afterAll(async () => {
  try {
    await browser?.close();
  } finally {
    await stack?.close();
  }
});

it("does the thing", async () => {
  const testPage = await openPage(browser, "my-spec");
  try {
    await openWorkspace(testPage.page, stack.webOrigin);
    // ... drive the real UI ...
  } catch (error) {
    await testPage.finish(true).catch(() => undefined);
    throw error;
  }
  await testPage.finish(false);
});
```

Rules that keep the suite deterministic:

- Never sleep. Wait on a locator, a visible state, or `expect.poll` with an
  explicit `{ timeout }` (the default poll timeout is 1000 ms).
- Assert product behavior through the UI, and use `stack.readProviderLog()` or
  `stack.workos.currentMagicAuth(email)` to check what crossed the stubbed
  boundaries. Use `stack.readThreads()` for a second, independent read of the
  durable host journal.
- Use `stack.workspace.finishTurnPath` to release a `HOLD` turn from the fake
  provider; write `"FAIL_FIXTURE"` into a message to make the provider fail.
- A new spec file pays one stack boot (~8–12 s) plus the first Vite transform.
  Prefer adding cases to an existing file when they share setup.

## Why the web client is served by Vite, not `apps/web/dist`

The suite is a developer and CI gate, not a packaging check. Serving the client
from its dev server keeps the one command self-contained and avoids requiring a
production bundle before every run. The production bundle deserves a separate
packaging test; it is not claimed here.
