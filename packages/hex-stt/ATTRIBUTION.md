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
   (`spawnProcess`) instead of `node:child_process.spawn`, per this repository's
   rule that process creation stays behind the shared platform boundary.
3. `protocol.ts` ignores unknown model IDs when listing models from newer helpers.
4. `sdk/typescript/src/effect.ts` is omitted: the Effect API is optional in the
   upstream package (`peerDependenciesMeta.optional`) and Synara does not use it.

## The binary is not vendored

The Rust helper (`hex`, ~108–124 MB per platform) and the models (~0.25–2.2 GB
each) are **not** in this repository. See
[`../../docs/dictation.md`](../../docs/dictation.md) for the download, pinning,
and packaging strategy.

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

The models are separate works that Hex downloads after first run. Synara never
ships them, but the settings screen names the model it installed, so this table
is the attribution surface if a build ever does bundle weights.

| Catalog id               | Weights                                                    | License    |
| ------------------------ | ---------------------------------------------------------- | ---------- |
| `parakeet_unified_en`    | NVIDIA Parakeet Unified English (0.6B, via transcribe.cpp) | CC-BY-4.0  |
| `parakeet_v3`            | NVIDIA Parakeet TDT 0.6B v3                                | CC-BY-4.0  |
| `whisper_large_v3_turbo` | OpenAI Whisper large-v3-turbo                              | MIT        |
| `qwen3_asr06_b`          | Qwen3-ASR 0.6B                                             | Apache-2.0 |
| `qwen3_asr_1_7b`         | Qwen3-ASR 1.7B                                             | Apache-2.0 |
| `sense_voice_small`      | FunAudioLLM SenseVoice Small                               | Apache-2.0 |

**Model integrity is Hex's check, not Synara's.** The helper downloads each file
and records its own `verified` marker, which Synara only passes through in the
model list; this repository has no independent hash or signature for any weight
file. The engine binary is different: `verifyHexEngineBinary` hashes it against
the pinned release and the settings screen reports when it is not that build.
Synara records the model id and size for the picker. The inference runtime (transcribe.cpp, ggml, and the vendored
`transcribe-rs`) is MIT or Apache-2.0 as declared in Hex's
`THIRD_PARTY_NOTICES.md`.
