# Built-in dictation (on-device)

Composer dictation runs on [Hex](https://github.com/anomalyco/hex), a local
speech engine, on the Synara server host. A remote browser sends the recording
to its Synara host before that host transcribes it. The previous path
uploads a 24 kHz WAV clip to `chatgpt.com/backend-api/transcribe` with the
user's ChatGPT session (`packages/shared/src/chatGptVoiceTranscription.ts`);
that path still exists and is what "cloud" means here.

## What runs where

```
composer mic (24 kHz mono WAV)
  └─ POST /api/voice/transcribe   (web + desktop: wsNativeApi)
     or WS server.transcribeVoice
        └─ apps/server/src/localVoice.ts
             ├─ on-device: packages/hex-stt → `hex service --embedded` (child process)
             └─ cloud fallback: provider adapter → chatgpt.com/backend-api/transcribe
```

- `packages/hex-stt` holds the vendored TypeScript client of `@kitlangton/hex`
  0.3.1 (`src/vendor/hexSdk`, MIT — see
  [ATTRIBUTION](../packages/hex-stt/ATTRIBUTION.md)), the curated model
  catalog, helper resolution, and `LocalTranscription`, which owns the child
  process, model preparation, cancel, and the serialized transcribe path.
- **Not vendored:** the Hex desktop shell (its Rune UI, meetings, history,
  screenshot, annotation, and updater code). Synara keeps its own composer and
  settings surfaces and only drives the engine. Stated as an assumption: the
  task asked for the engine/SDK core, not a second dictation app.
- The helper is a **native child process**, not a Node module: it prints one
  `{"type":"ready","url":…,"token":…}` line on stdout and serves an idle-only,
  token-authenticated HTTP API on loopback. The on-device engine keeps
  transcription on the server host.

## Engine resolution

`resolveHexEngine` tries, in order:

1. `voice.enginePath` from settings (Settings › Chats › Dictation), then
2. `SYNARA_HEX_ENGINE` (a packaged desktop app passes the path it bundled), then
3. `<resources>/hex/hex` when a bundle directory is supplied, then
4. `hex` on `PATH`.

The binary is probed with `hex --version`; a binary that does not answer is
reported as unavailable instead of failing mid-dictation. Its SHA-256 is also
compared with the pinned release for this platform
(`verifyHexEngineBinary`), and the settings screen says when the helper in use is
not that build — a `PATH` or custom path is allowed but never mistaken for the
verified artifact. When nothing is
found, **Local Only** reports that the helper is missing. Users can choose
**Local with ChatGPT fallback** or **Cloud (ChatGPT)** to allow sending audio
to ChatGPT.

## Models, first run, and fallback

- Model files are downloaded by Hex into
  `<stateDir>/hex/models` (macOS/Linux/Windows paths are Hex's own; Synara
  points `HEX_APPLICATION_SUPPORT_DIR` at its state directory so dictation never
  rewrites a Hex desktop user's settings).
- The settings screen calls `server.prepareLocalVoiceModel`, which starts the
  download in the background; `server.localVoiceStatus` reports
  `downloading`/`verifying`/`loading`/`ready`/`failed` plus byte counts, so the
  progress bar is polled, not streamed. `server.cancelLocalVoiceDownload` aborts
  it and leaves no partial model (Hex verifies before accepting a file).
- `transcribe` checks that the selected model is installed before preparing
  it. If it is missing, **Local Only** stops and **Local with ChatGPT fallback**
  uses the cloud.
- **On-device fails closed for every failure code**, not just the anticipated
  ones: `apps/server/src/localVoice.ts` wraps _any_ local failure in
  `LocalVoiceUnavailableError` when the mode is `on-device` (silent clip, load
  failure, busy, cancel, missing model, missing engine, crash, or an error added
  later), so neither transport can fall through to an upload. Cancelled
  dictations and clips rejected because the helper is busy also stop in
  the cloud fallback mode. Other local failures in that mode return an explicit `fallback`
  outcome and the cloud response carries `fallbackReason`
  (`on-device-<code>`), so a fallback is never silent.
- One helper stays alive across clips and keeps the model resident; it restarts
  only when the model, language, or vocabulary changes. A crash is reported as a
  failed dictation (and re-prepared on the next clip) rather than silently
  uploading audio the user expected to stay local.

## Settings

Server-backed, so they apply to the host that transcribes:

| Key                     | Meaning                                                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `voice.engine`          | `on-device` (Local Only, the default), `auto-with-cloud-fallback` (opt in to ChatGPT fallback), `cloud` (always ChatGPT) |
| `voice.model`           | model id from the catalog; empty means the language default                                                              |
| `voice.language`        | primary subtag (`en`, `de`, `zh`, `yue`); empty means auto                                                               |
| `voice.vocabulary`      | `{ term, soundsLike[] }` entries                                                                                         |
| `voice.vocabularyBoost` | `off` / `light` / `normal` / `strong`                                                                                    |
| `voice.enginePath`      | explicit helper path                                                                                                     |

Vocabulary is written to `<stateDir>/hex/settings.json` before the helper
starts, because Hex reads it once at startup and biases Parakeet through
`transcription_bias` and Whisper/Qwen through `transcription_prompt`. Editing the
list restarts the helper on the next clip.

Mic permission stays where it already was: `getUserMedia` in
`apps/web/src/lib/voiceRecorder.ts` prompts on the first recording and reports a
clear failure when the user denies it. Nothing new is requested at app start.

A saved `cloud` choice is retained. The earlier draft stored `auto` by
default and could not distinguish a deliberate choice from that default.
Those values now load as Local Only. Select **Local with ChatGPT fallback**
in Settings to opt in again.

## Packaging

The helper and the models are **not** in this repository:

- `.gitignore` excludes `packages/hex-stt/vendor/` and `packages/hex-stt/models/`.
- `packages/hex-stt/src/engineManifest.ts` pins Hex 3.6.1 per platform with the
  release sha256 and size (`bun packages/hex-stt/scripts/fetch-engine.ts` downloads
  and verifies it into `packages/hex-stt/vendor/<platform>-<arch>/`).
- `scripts/build-desktop-artifact.ts` copies `SYNARA_HEX_ENGINE_DIR` into
  `resources/hex/` when the release workflow sets it, and
  `apps/desktop/src/main.ts` passes `SYNARA_HEX_ENGINE` to the backend. A build
  without it still succeeds. Local dictation requires an installed helper.

Download-size impact, per platform: about +41.6 MB macOS arm64 (the published
archive's compressed size; the unpacked helper is larger inside the installed
app), +123.6 MB Linux x64, +108.9 MB Linux arm64, +112.2 MB Windows x64, and
+88.8 MB Windows arm64. macOS x64 has no pinned Hex helper, so that artifact
ships without a bundled helper. Model weights add 0 MB to the bundle: the
smallest useful model is 252 MB (SenseVoice Small), the default Parakeet
Unified English is 731 MB, and they are downloaded after first run into the
user's data directory.

## Measured latency and accuracy

Measured on this Linux x64 cloud machine (2 vCPU, no GPU) with the pinned Hex
3.6.1 binary, 24 LibriSpeech `dev-clean` clips (128.4 s of audio total),
PCM converted to 24 kHz mono WAV:

| Path                                                    | Model                           | Mean latency                                            | p50    | RTF   | WER    |
| ------------------------------------------------------- | ------------------------------- | ------------------------------------------------------- | ------ | ----- | ------ |
| On-device                                               | `parakeet_unified_en` (default) | 768 ms                                                  | 640 ms | 0.144 | 3.98 % |
| On-device, cold start (first clip, model load included) | `parakeet_unified_en`           | 2.39 s (HTTP)                                           | —      | —     | —      |
| Cloud (previous path)                                   | ChatGPT backend                 | **not measurable here** (needs a Codex/ChatGPT session) | —      | —     | —      |

Warm end-to-end latency through the real HTTP route (`POST
/api/voice/transcribe`) was 336–774 ms for 1–3 s clips including HTTP and
base64 decode, versus 2.39 s for the first clip while the model loaded.

Vocabulary bias, measured on Hex's TTS fixture (8 clips, `parakeet_unified_en`):
exact-term recall 5/8 → **7/8**, mean WER 21.2 % → **17.0 %** with the vocabulary
list vs. without.

On 24 clips the WER sample has roughly ±1.3 pp of sampling error, so "≈4 %" is
the honest reading of 3.98 %.

`whisper_large_v3_turbo` was downloaded and a run was started, but the
benchmark was killed when this 8 GB machine hit its memory cap; its numbers are
unverified here. Hex publishes ~19x realtime and 2.01 % LibriSpeech test-clean
WER for it.

WER is computed case- and punctuation-insensitively over the reference
transcripts, so punctuation-only differences do not count.

## Tests

- `packages/hex-stt/src/*.test.ts`: engine resolution order,
  non-executable and missing helpers, probe failure, model catalog and language
  hints, vocabulary parsing and Hex's settings shape, and every transcription
  fallback (engine missing, model missing, busy, cancelled, crashed helper,
  progress states).
- `apps/server/src/localVoice.test.ts`: mode resolution for
  Local Only by default, explicit cloud fallback when the model is missing,
  vocabulary pass-through, and download cancellation.
- `apps/web/src/components/ChatView.logic.test.ts`: dictation is offered when an
  on-device model is ready even signed out, and not offered otherwise.
