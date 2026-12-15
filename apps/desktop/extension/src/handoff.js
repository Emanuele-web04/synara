// @ts-check
/// <reference path="./chrome.d.ts" />
// ---- in-page handoff card ---------------------------------------------------------

/**
 * Injected into the page: a card in its own shadow root, so page CSS cannot reach it.
 * `waiting` is the only state with a live button; `continued`, `cancelled` and
 * `expired` are terminal notices that remove themselves, so a finished handoff never
 * leaves a button that does nothing.
 * @param {string} message Instruction to display.
 * @param {string} handoffId Pending request identifier.
 * @param {string} state Current handoff state.
 * @param {string} url Expected document URL.
 * @param {(id:string)=>void} [resume] Firefox continuation in the isolated world.
 */
export function showHandoffCard(message, handoffId, state, url, resume) {
  if (location.href !== url) return;
  const existing = document.getElementById("synara-handoff-host");
  existing?.remove();
  const host = document.createElement("div");
  host.id = "synara-handoff-host";
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  const shadow = host.attachShadow({ mode: "open" });
  const card = document.createElement("div");
  card.style.cssText =
    "pointer-events:auto;position:fixed;right:20px;bottom:20px;max-width:360px;background:#0f1115;color:#f1f3f5;font:14px/1.45 system-ui,sans-serif;border-radius:14px;padding:16px 18px;box-shadow:0 12px 40px rgba(0,0,0,.45);border:1px solid #2b2f36;";
  const title = document.createElement("div");
  title.textContent = "Synara Browser needs you";
  title.style.cssText = "font-weight:600;margin-bottom:6px;";
  const body = document.createElement("div");
  body.textContent = message;
  body.style.cssText = "color:#c9ced6;margin-bottom:12px;white-space:pre-wrap;";
  /** @type {Record<string,string>} */
  const terminal = {
    continued: "Handed back to Synara.",
    cancelled: "This page was handed back.",
    expired: "This request expired — ask Synara to start the handoff again.",
  };
  const wait = document.createElement("div");
  if (state === "waiting") {
    body.textContent = message;
    const button = document.createElement("button");
    button.textContent = "Continue";
    button.style.cssText =
      "pointer-events:auto;background:#1971c2;color:#fff;border:0;border-radius:9px;padding:8px 14px;font:inherit;font-weight:600;cursor:pointer;";
    button.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      if (resume) resume(handoffId);
      else void chrome.runtime.sendMessage({ type: "synara.continue", handoffId });
      host.remove();
    });
    wait.append(button);
  } else {
    title.textContent = "Synara Browser";
    body.textContent = terminal[state] ?? terminal.expired ?? "";
    body.style.color = "#8d95a1";
    setTimeout(() => host.remove(), 8_000);
  }
  card.append(title, body, wait);
  shadow.append(card);
  document.documentElement.append(host);
}

export function hideHandoffCard() {
  document.getElementById("synara-handoff-host")?.remove();
}
