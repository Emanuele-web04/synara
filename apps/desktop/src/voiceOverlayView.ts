// FILE: voiceOverlayView.ts
// Purpose: The passive, self-contained view for dictation outside Synara.
// Layer: Desktop main process

import type { DictationOverlayTheme } from "@synara/contracts";

export type VoiceOverlayPhase = "starting" | "recording" | "processing" | "error";

// No app preload, external assets, or page scripts. Keep the live region separate
// from the meter so assistive technology announces only changes of phase.
export const VOICE_OVERLAY_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Synara dictation</title>
<style>
  body {
    margin: 0; height: 100vh; display: grid; place-items: center;
    --surface: #171719; --ink: #fafafa; --accent: #869dff;
    font: 500 13px/1.35 system-ui, sans-serif;
  }
  main {
    max-width: calc(100vw - 24px); min-height: 34px; padding: 6px 14px;
    box-sizing: border-box; overflow: hidden; border-radius: 999px;
    display: flex; align-items: center; justify-content: center; gap: 9px;
    color: var(--ink); background: var(--surface);
    border: 1px solid color-mix(in srgb, var(--ink) 18%, transparent);
    box-shadow: 0 3px 10px #0002, inset 0 0 14px color-mix(in srgb, var(--accent) 10%, transparent);
    white-space: nowrap; user-select: none;
  }
  svg, #meter, #words { display: none }
  [data-phase=recording] .mic, [data-phase=starting] .spinner, [data-phase=processing] .spinner, [data-phase=error] .warning {
    display: block; flex: none;
  }
  .mic { color: var(--accent) }
  [data-phase=recording] #words:not(:empty) {
    display:flex; justify-content: flex-end; min-width:0; overflow: hidden;
  }
  #words span { flex:none }
  #words[data-long=true] { mask-image:linear-gradient(to right, transparent,black 1.3em) }
  #words[data-long=true]:dir(rtl) { mask-image:linear-gradient(to left, transparent,black 1.3em) }
  [data-phase=recording] #words:not(:empty) ~ [role=status] { position:absolute; clip-path:inset(50%) }
  @media (prefers-reduced-motion: no-preference) {
    [data-phase=recording] [role=status] { position: absolute; clip-path: inset(50%) }
    [data-phase=recording] #words:empty + #meter { display: flex; align-items: center; gap: 3px; color:var(--accent) }
    .spinner { animation: spin 1s linear infinite }
  }
  @keyframes spin { to { transform: rotate(1turn) } }
  i { width: 2px; height: 3px; border-radius: 3px; background: currentColor; opacity: .55 }
  i.signal { opacity: .85; height: 9px }
  i.peak { opacity: 1; height: 17px }
  @media (prefers-contrast: more), (forced-colors: active) {
    main { border: 2px solid currentColor; background: Canvas; color: CanvasText; box-shadow:none }
    .mic, #meter { color: inherit !important }
    i { opacity: 1 }
  }
</style>
</head>
<body>
<main>
  <svg class="mic" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
    <rect x="5.5" y="1" width="5" height="9" rx="2.5" fill="currentColor"/>
    <path d="M3 7a5 5 0 0 0 10 0M8 12v3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  </svg>
  <div id="words" dir="auto"></div>
  <div id="meter" aria-hidden="true">${"<i></i>".repeat(19)}</div>
  <svg class="spinner" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14">
    <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="25 10" stroke-linecap="round"/>
  </svg>
  <svg class="warning" aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5">
    <circle cx="7" cy="7" r="6"/><path d="M7 3.5v4M7 9v1.5"/>
  </svg>
  <span role="status" aria-atomic="true"></span>
</main>
</body>
</html>`;

function validTheme(value: unknown): value is DictationOverlayTheme {
  if (!value || typeof value !== "object") return false;
  const { background, foreground, accent, fontSize } = value as Record<string, unknown>;
  return (
    [background, foreground, accent].every(
      (color) => typeof color === "string" && /^#[0-9a-f]{6}$/iu.test(color),
    ) &&
    typeof fontSize === "number" &&
    fontSize >= 8 &&
    fontSize <= 28
  );
}

// JSON string literals and textContent keep dictated text out of markup.
// No app preload, user-supplied style rules or provider errors reach this view.
export function voiceOverlayFrame(
  phase: VoiceOverlayPhase,
  level?: number,
  preview = "",
  theme?: unknown,
): string {
  const colors = validTheme(theme)
    ? [theme.background, theme.foreground, theme.accent, theme.fontSize]
    : null;
  const state =
    phase === "starting"
      ? "starting"
      : phase === "recording"
        ? "recording"
        : phase === "processing"
          ? "processing"
          : "error";
  const sample = typeof level === "number" && Number.isFinite(level) ? level : 0;
  const mark = sample >= 0.24 ? "peak" : sample >= 0.035 ? "signal" : "";
  return `(() => {
    const body = document.body;
    const state = "${state}";
    const meter = document.getElementById("meter");
    const colors=${JSON.stringify(colors)};
    if(colors && !body.dataset.themed) {
      body.style.setProperty("--surface",colors[0]);
      body.style.setProperty("--ink",colors[1]);
      body.style.setProperty("--accent",colors[2]);
      body.style.fontSize=colors[3]+"px";
      body.dataset.themed="true";
    }
    const words=document.getElementById("words");
    const text=${JSON.stringify(state === "recording" ? preview.slice(-512) : "")};
    if(words.textContent!==text) {
      words.replaceChildren();
      if(text) {
        const span=document.createElement("span");
        span.textContent=text;
        words.append(span);
        words.dataset.long=String(span.offsetWidth>words.clientWidth);
      }
    }
    if (body.dataset.phase !== state) {
      body.dataset.phase = state;
      body.querySelector("[role=status]").textContent =
        { starting: "Opening mic", recording: "Recording", processing: "Transcribing", error: "Dictation failed" }[state];
      for (const dot of meter.children) dot.className = "";
    }
    if (state === "recording") {
      const dot = meter.firstElementChild;
      dot.className = "${mark}";
      meter.append(dot);
    }
  })()`;
}
