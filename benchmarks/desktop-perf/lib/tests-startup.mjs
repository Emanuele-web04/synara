// Startup: spawn of the Electron process -> first paint, sidebar, transcript, typing.
import { spawnSync } from "node:child_process";
import { LAST_ROUTE_THREAD } from "./builds.mjs";
import { sleep, waitFor } from "./cdp.mjs";
import { SELECTORS, typeCharacter } from "./drive.mjs";
import {
  attachMainPage,
  launchDesktop,
  freePort,
  frontmostProblem,
  quitDesktop,
  processTree,
} from "./launch.mjs";

// Runs in the renderer. A mounted editor behind a modal cannot accept user input.
function probe({ composer, messageRow }) {
  const { innerWidth, innerHeight } = window;
  function visible(element) {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right);
    const bottom = Math.min(innerHeight, rect.bottom);
    return (
      right > left &&
      bottom > top &&
      element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))
    );
  }
  const shown = (selector) =>
    document.visibilityState === "visible" &&
    Array.from(document.querySelectorAll(selector)).find(visible);
  const editor = shown(composer);
  const paint = performance.getEntriesByName("first-contentful-paint", "paint")[0];
  return {
    composer: Boolean(editor),
    composerFocused: Boolean(
      editor &&
      document.hasFocus() &&
      editor.isContentEditable &&
      editor.contains(document.activeElement),
    ),
    composerText: editor ? editor.innerText.replace(/\n/g, "") : "",
    sidebar: Boolean(shown('li[data-thread-item="true"]')),
    transcript: Boolean(shown(messageRow)),
    firstContentfulPaintEpochMs: paint ? performance.timeOrigin + paint.startTime : null,
    url: location.href,
  };
}

// Give the text and restored thread a chance to paint, then check they survived.
// A hidden window may stop receiving animation frames.
function afterFrame() {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), 500);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(timeout);
        resolve(true);
      }),
    );
  });
}

const now = () => performance.timeOrigin + performance.now();

async function measureReady(session, startedAt, expectTranscript, timeoutMs, marks) {
  const since = (epoch) => Math.round(epoch - startedAt);
  const deadline = startedAt + timeoutMs;
  const letters = "cdefghijklmnopqrstuvwxyz";
  const letter = () => letters[Math.floor(Math.random() * letters.length)];
  const sentinel = letter() + letter();
  let before;
  let painted = false;
  while (now() < deadline) {
    let state;
    try {
      state = await session.call(probe, SELECTORS);
    } catch (error) {
      if (!/context.*destroyed|cannot find context/i.test(error.message)) throw error;
      await sleep(10);
      continue;
    }
    const at = since(now());
    if (state.firstContentfulPaintEpochMs >= startedAt)
      marks.firstPaintMs ??= since(state.firstContentfulPaintEpochMs);
    if (state.sidebar) marks.sidebarRowsMs ??= at;
    const expectedRoute = !expectTranscript || state.url.includes(LAST_ROUTE_THREAD);
    if (expectedRoute && state.transcript) marks.transcriptMs ??= at;
    if (state.composer) marks.composerVisibleMs ??= at;
    if (state.composerFocused) marks.composerFocusedMs ??= at;
    if (expectedRoute && state.composerFocused && before === undefined) {
      before = state.composerText;
      await typeCharacter(session, sentinel[0]);
      await typeCharacter(session, sentinel[1]);
      continue;
    }
    // A restored draft might already contain the sentinel. Verify the actual insertion.
    const text = state.composerText;
    const inserted =
      before !== undefined &&
      text.length === before.length + 2 &&
      [...text.matchAll(new RegExp("(?=" + sentinel + ")", "g"))].some(
        ({ index }) => text.slice(0, index) + text.slice(index + 2) === before,
      );
    if (expectedRoute && state.composerFocused && inserted) {
      marks.typingMs ??= at;
      if (!expectTranscript || (state.transcript && state.sidebar)) {
        if (painted) {
          marks.readyMs = at;
          return;
        }
        painted = await session.call(afterFrame);
        continue;
      }
    }
    painted = false;
    await sleep(8);
  }
  throw new Error(
    marks.typingMs === undefined
      ? `no verified input on the expected route within ${timeoutMs} ms`
      : `typed draft and restored view did not stay visible within ${timeoutMs} ms`,
  );
}

// Send only to the isolated Electron PID. Never use global keystrokes. Take the
// timestamp in the helper immediately before dispatch, excluding osascript startup.
function macAction(app, action) {
  if (app.exited() || !Number.isSafeInteger(app.pid) || app.pid <= 0)
    throw new Error("benchmark process unavailable");
  const result = spawnSync(
    "/usr/bin/osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      `
    ObjC.import("ApplicationServices");
    ObjC.import("AppKit");
    function run([pidString, action]) {
      const pid = Number(pidString);
      if (action === "reopen") {
        // kCoreEventClass / kAEReopenApplication, sent without waiting for a reply.
        const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
        const event = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(
          0x61657674, 0x72617070, target, -1, 0);
        const error = Ref();
        const start = Date.now();
        event.sendEventWithOptionsTimeoutError(1, 2, error);
        if (error[0]) throw new Error(ObjC.unwrap(error[0].localizedDescription));
        return String(start);
      }
      if (!$.AXIsProcessTrusted()) throw new Error("macOS Accessibility permission is required");
      if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== pid)
        throw new Error("benchmark app is not frontmost");
      const keys = [true, false].map(down => {
        const key = $.CGEventCreateKeyboardEvent(null, action === "close" ? 13 : 12, down);
        $.CGEventSetFlags(key, $.kCGEventFlagMaskCommand);
        return key;
      });
      const start = Date.now();
      keys.forEach(key => $.CGEventPostToPid(pid, key));
      return String(start);
    }
  `,
      String(app.pid),
      action,
    ],
    { encoding: "utf8", timeout: 5000 },
  );
  const startedAt = Number(result.stdout);
  if (result.status !== 0 || !Number.isFinite(startedAt) || !startedAt)
    throw new Error(result.stderr || `failed to dispatch ${action}`);
  return startedAt;
}

export async function measureLaunch({
  build,
  home,
  expectTranscript,
  nativeWindow = false,
  timeoutMs = 90_000,
}) {
  const app = launchDesktop({
    buildDir: build.dir,
    home: home.home,
    profile: home.profile,
    debugPort: await freePort(),
  });
  const marks = {};
  let failure = null;
  let session = null;
  try {
    const attached = await attachMainPage(app, { timeoutMs });
    session = attached.session;
    marks.windowTargetMs = Math.round(now() - app.spawnedAtEpochMs);
    await measureReady(session, app.spawnedAtEpochMs, expectTranscript, timeoutMs, marks);
    failure = frontmostProblem(app, "at the end of startup");
    if (nativeWindow && !failure) {
      const closeAt = macAction(app, "close");
      await waitFor(() => session.evaluate("document.visibilityState === 'hidden'"), {
        timeoutMs: 5000,
        intervalMs: 8,
        label: "window to hide",
      });
      marks.closeMs = Math.round(now() - closeAt);
      const reopenAt = macAction(app, "reopen");
      marks.reopen = {};
      await measureReady(session, reopenAt, expectTranscript, 10000, marks.reopen);
      failure = frontmostProblem(app, "after reopening");
    }
  } catch (error) {
    failure = error.message.split("\n")[0];
  }
  const processesBeforeQuit = processTree(app.pid).length;
  session?.close();
  const quit = await quitDesktop(app, {
    requestQuit: nativeWindow && !failure ? () => macAction(app, "quit") : undefined,
  });
  return {
    at: new Date(app.spawnedAtEpochMs).toISOString(),
    ...marks,
    quitMs: quit.quitMs,
    quitForced: quit.forced,
    processesBeforeQuit,
    survivorsAfterQuit: quit.survivors.length,
    failed: failure ?? quit.failed,
  };
}
