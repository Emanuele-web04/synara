# Vendored Hex speech engine — license and attribution

Synara's composer dictation runs on [Hex](https://github.com/anomalyco/hex), a
local, on-device voice appliance by Anomaly (`anomalyco/hex`, MIT).

## What is vendored and what is not

Vendored, unmodified except for the changes below:

- `src/vendor/hexSdk/` — the TypeScript client of `@kitlangton/hex` 0.3.1
  (`sdk/typescript/src` in the Hex repository, MIT): `client.ts`, `errors.ts`,
  `helper.ts`, `host.ts`, `protocol.ts`, `sse.ts`, `streams.ts`, `types.ts`,
  `index.ts`.

**Not** vendored: the Hex desktop shell (Rune UI, `src/rune_ui`, the Electron
nonexistent — Hex is native Rust — windowing, meetings, history, screenshot,
annotation, and updater code). Synara keeps its own composer UX and only drives
the engine as a child process.

Local changes to vendored files:

1. Relative imports drop the `.js` extension so the files resolve under the
   repository's `moduleResolution: "Bundler"` TypeScript config.
2. `host.ts` spawns the helper through `@synara/shared/processRuntime`
   (`spawnProcess`) and stops it with `signalOwnedChildProcess`, instead of
   `node:child_process.spawn` and a bare `child.kill`, per this repository's rule
   that process creation and teardown stay behind the shared platform boundary.
   On POSIX the signal is Node's direct `child.kill`; on Windows it stops the
   owned tree through the `taskkill /T` boundary. Startup and teardown handle
   cancellation, failed spawns and pipe failures. Shutdown waits for exit and
   reports helpers that remain alive after escalation.
3. `protocol.ts` ignores unknown model IDs when listing models from newer helpers.
4. `types.ts` recognizes `cohere_transcribe_2_nano` from Hex 3.7.0 and newer.
5. `sdk/typescript/src/effect.ts` is omitted: the Effect API is optional in the
   upstream package (`peerDependenciesMeta.optional`) and Synara does not use it.

## Adapted recorder logic

`apps/web/src/lib/liveDictation.ts` adapts the adaptive floor and frame energy
calculation from `src/transcription/pause_segmenter.rs` and the spacing rules
from `src/transcription/cjk_spacing.rs` in
[kartikkabadi/hex at 04108db](https://github.com/kartikkabadi/hex/tree/04108db/src/transcription).
Synara applies these to browser audio blocks, limits concurrent previews and
uses the embedded clip endpoint for every model. The model catalog uses the
language lists in that revision’s `artifacts.rs` and `languages.rs`.
These portions are copyright (c) 2026 Christopher Langton, under the MIT
license reproduced below.

## The binary is not vendored

The release build downloads the pinned [Hex 3.8.1](https://github.com/anomalyco/hex/releases/tag/v3.8.1)
helper. On macOS the package keeps the signed bundle intact and runs its
embedded service through a relative link. Its [third-party notices](https://github.com/anomalyco/hex/blob/v3.8.1/THIRD_PARTY_NOTICES.md)
cover compiled dependencies and model conversions. See [dictation](../../docs/dictation.md)
for the download, pinning and packaging strategy.

## License

Hex is MIT licensed:

```
MIT License

Copyright (c) Anomaly

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Model licenses

Synara ships no model weights. Hex downloads them on request. The default is
[Cohere Transcribe 2 Nano](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano),
converted to [Q8_0 GGUF by handy-computer](https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/tree/e964315c3683c5c767418452ccce0819f455ac11)
under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

| Catalog id                 | Weights                                                                       | License                   |
| -------------------------- | ----------------------------------------------------------------------------- | ------------------------- |
| `cohere_transcribe_2_nano` | Cohere Transcribe 2 Nano                                                      | Apache-2.0                |
| `parakeet_unified_en`      | NVIDIA Parakeet Unified English (0.6B)                                        | NVIDIA Open Model License |
| `parakeet_v3`              | NVIDIA Parakeet TDT 0.6B v3                                                   | CC-BY-4.0                 |
| `parakeet_ultra`           | Moondream Parakeet Ultra, based on NVIDIA Parakeet v3, GGUF by handy-computer | CC-BY-4.0                 |
| `whisper_large_v3_turbo`   | OpenAI Whisper large-v3-turbo                                                 | MIT                       |
| `qwen3_asr06_b`            | Qwen3-ASR 0.6B                                                                | Apache-2.0                |
| `qwen3_asr_1_7b`           | Qwen3-ASR 1.7B                                                                | Apache-2.0                |

[Parakeet Unified English](https://huggingface.co/nvidia/parakeet-unified-en-0.6b)
uses the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/).
Older helpers may report an installed SenseVoice Small (`sense_voice_small`).
[Hex removed that download](https://github.com/anomalyco/hex/pull/3514) because
the FunASR Model License 1.1 restricts those weights to reference and learning.

Hex verifies the [pinned model files](https://github.com/anomalyco/hex/blob/v3.8.1/src/transcription/artifacts.rs)
and records a verification receipt. Synara checks the helper executable against
its own release manifest and uses Hex's verification status for model files.
