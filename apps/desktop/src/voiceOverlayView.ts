// FILE: voiceOverlayView.ts
// Purpose: The passive, self-contained view for dictation outside Synara.
// Layer: Desktop main process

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
  body { margin: 0 }
  main {
    height: 100vh; box-sizing: border-box; overflow: hidden;
    display: flex; align-items: center; justify-content: center; gap: 8px;
    background: #101012; color: #fafafa; border: 1px solid #ffffff50; border-radius: 100vh;
    font: 500 .75rem system-ui, sans-serif; white-space: nowrap; user-select: none;
  }
  svg, #meter { display: none }
  [data-phase=recording] .mic, [data-phase=starting] .spinner, [data-phase=processing] .spinner, [data-phase=error] .warning {
    display: block; flex: none;
  }
  .mic, .warning { color: #ff8a79 }
  [data-phase=error] main { gap: 5px }
  @media (prefers-reduced-motion: no-preference) {
    [data-phase=recording] [role=status] { position: absolute; clip-path: inset(50%) }
    [data-phase=recording] #meter { display: flex; align-items: center; gap: 2px }
    .spinner { animation: spin 1s linear infinite }
  }
  @keyframes spin { to { transform: rotate(1turn) } }
  i { width: 2px; height: 2px; border-radius: 50%; background: currentColor; opacity: .45 }
  i.signal { opacity: 1; box-shadow: 0 4px, 0 -4px }
  i.peak { opacity: 1; box-shadow: 0 4px, 0 -4px, 0 8px, 0 -8px }
  @media (prefers-contrast: more), (forced-colors: active) {
    html { forced-color-adjust: none }
    main { border: 2px solid currentColor; background: Canvas; color: CanvasText }
    .mic, .warning { color: inherit }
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

// Send only a fixed state and a quantized sample to the isolated page. A missing
// sample leaves the meter quiet. Never render provider messages or dictated text.
export function voiceOverlayFrame(phase: VoiceOverlayPhase, level?: number): string {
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
