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
  └─ POST /api/voice/transcribe-on-device (on-device only, no legacy fallback)
     or POST /api/voice/transcribe (cloud allowed)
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
  settings surfaces. The web recorder adapts pause detection and transcript
  spacing from [Kartik’s Hex fork](https://github.com/kartikkabadi/hex/tree/04108db/src/transcription).
  The native helper remains the pinned Hex release. Fork-specific Apple
  Silicon batching and speculative native decoder changes require a separate
  helper build.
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

- With no saved model choice, Synara offers [Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano)
  when the helper lists it and the selected language is supported. Hex 3.7.0
  introduced Nano. It detects 14 languages when the language is set to Auto.
  An explicit language helps with short clips. Older helpers and unsupported
  languages keep the language-specific recommendation. If that model is
  already installed, Synara keeps it until Nano is installed or the user
  selects a different model. If neither recommended model is installed,
  Synara checks for other verified models compatible with the language before
  offering a download. A saved choice always takes precedence.
- Model files are downloaded by Hex into
  `<stateDir>/hex/models` (macOS/Linux/Windows paths are Hex's own; Synara
  points `HEX_APPLICATION_SUPPORT_DIR` at its state directory so dictation never
  rewrites a Hex desktop user's settings).
- The settings screen calls `server.prepareLocalVoiceModel`, which starts the
  download in the background; `server.localVoiceStatus` reports
  `downloading`/`verifying`/`loading`/`ready`/`failed` plus byte counts, so the
  progress bar is polled. `server.cancelLocalVoiceDownload` stops the download.
  Hex can resume partial files and verifies the full model before use.
- `transcribe` checks that Hex reports the model as installed and verified
  before preparing it. If setup is incomplete, **Local Only** stops and **Local with ChatGPT fallback**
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
  only when the model, language, vocabulary, or vocabulary boost changes. A crash is reported as a
  failed dictation (and re-prepared on the next clip) rather than silently
  uploading audio the user expected to stay local.

## Live words and waveform

Under **Settings › Chats › Dictation**, choose **Local Only** and **Live words**
(the defaults) or **Waveform**. This display preference stays on this device.
The first mic click offers the selected model download, about 528 MB for Nano.
Setup requires confirmation and leaves the mic closed. The six choices are Nano,
Parakeet Unified English, Parakeet v3, Parakeet Ultra, Whisper large-v3-turbo
and Qwen3-ASR 0.6B. An existing Qwen3-ASR 1.7B selection still works.
Ultra is enabled inside Synara’s isolated Hex settings. Language choices follow
the model. Parakeet v3 and Ultra always detect the language, Unified is English,
and Whisper offers 100 explicit languages plus Auto.

Opening the microphone starts loading verified local weights. All six models
use the same recorder. During capture it sends bounded WAV snapshots to the
connected host’s local-only route. One request runs at a time. **Live words**
shows tentative text inline and may revise recent words. **Waveform** skips
mid-phrase previews. Both can decode complete phrases during pauses. On a
remote connection this means audio reaches the Synara host before Stop,
even if the recording is later discarded. Cloud and cloud-fallback modes keep
the existing waveform and upload only after Stop.

The recorder reuses an exact snapshot or a phrase ending in confirmed quiet.
A clip with additional speech keeps the new audio for final decoding. A
failed preview, ambiguous ending or truncated window can fall back to decoding
the original audio. Timing depends on hardware and model. Whisper uses a
longer preview interval because its short-clip cost can be high on CPU.
Long gaps leave a short lead-in for the next preview. During multi-clip uploads
Synara skips chunks containing only digital silence. Both transports check
the PCM format, sample count and duration before sending a clip to a decoder.
Cancelling stops the pending browser upload and discards late responses.
It cannot retract audio that has already reached the host.
Only the final result enters the draft or the existing Enter-to-send flow.

## Settings

The connected host owns these settings. The browser keeps display and shortcut
preferences locally and does not reuse a host’s cloud choice, helper path or
vocabulary when connecting to another host.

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
list restarts the helper on the next clip. Synara replaces this file atomically
with owner-only permissions on POSIX. If saving fails, the local decoder stops
before it can load outdated spellings. Enter one spelling per line, for
example `OpenCode => open code, open coat`. Synara restores matching words and
aliases in a single pass, preferring longer matches. Nano uses these saved
spellings after decoding. Other models also offer **Vocabulary boost** with
Off, Light, Normal (default) and Strong. Off disables corrections on those models.

Mic permission stays where it already was: `getUserMedia` in
`apps/web/src/lib/voiceRecorder.ts` prompts on the first recording and reports a
clear failure when the user denies it. Nothing new is requested at app start.

A saved `cloud` choice is retained. The earlier draft stored `auto` by
default and could not distinguish a deliberate choice from that default.
Those values now load as Local Only. Select **Local with ChatGPT fallback**
in Settings to opt in again.

## Dictate in another app on macOS

In Settings › Chats › Dictation, choose Local Only and install a model. Use
the composer mic to grant microphone access. Allow Accessibility in macOS
for direct text insertion, then turn on **Dictate in other apps**. This setting
is off by default and stays on this Mac.

The default shortcut is Control + Option + D. Click the keycap beside the
switch and press a letter or digit with two modifiers including Control or
Command to change it. In a focused Synara chat, the shortcut toggles composer
dictation without opening the floating indicator.

With a supported text field focused outside Synara, press the saved shortcut.
Wait for the indicator to show recording. Press the shortcut again to finish
or Escape to discard. Recording stops automatically after two minutes.
Synara registers these shortcuts without monitoring other keystrokes.
The bottom-centered indicator uses the Synara theme and UI text size. Live
words shows recent text there, so choose Waveform for greater privacy during
screen sharing. External dictation uses the local desktop host and cannot
fall back to cloud transcription. Returning to Synara stops external capture and keeps the copy fallback even if
you switch away again before transcription finishes.

Synara checks the original field and selection again before insertion. If
either changed, use **Copy transcript** in Synara. The clipboard is untouched
until you choose to copy. Locking the screen, suspending the Mac, losing the
indicator or quitting Synara cancels capture.

## Packaging

The helper and the models are **not** in this repository:

- `.gitignore` excludes `packages/hex-stt/vendor/` and `packages/hex-stt/models/`.
- `packages/hex-stt/src/engineManifest.ts` pins Hex 3.8.1 per platform with the
  release size and SHA-256. `bun packages/hex-stt/scripts/fetch-engine.ts`
  verifies the helper and upstream third-party notices, then stages both
  with the license in `packages/hex-stt/vendor/<platform>-<arch>/`.
- On macOS the verified helper stays inside its signed bundle. A relative
  `hex` symlink points to `Hex.app/Contents/MacOS/hex`. Copying only the
  executable breaks signature validation. Synara launches the embedded
  service directly, without opening the Hex interface.
- `scripts/build-desktop-artifact.ts` copies `SYNARA_HEX_ENGINE_DIR` into
  `resources/hex/` when the release workflow sets it, and
  `apps/desktop/src/main.ts` passes `SYNARA_HEX_ENGINE` to the backend. A build
  without it still succeeds. Local dictation requires an installed helper.

The pinned downloads are 45.3 MB for macOS arm64 (compressed archive),
138.5 MB for Linux x64, 121.2 MB for Linux arm64, 123.9 MB for Windows x64
and 97.7 MB for Windows arm64. macOS x64 has no bundled helper.
Model weights are separate. Nano's Q8_0 download is 527,797,280 bytes
(about 528 MB). Hex can also fetch a 1.24 MB speech detector at setup.
