// FILE: voiceTranscription.ts
// Purpose: Owns the desktop-specific voice transcription flow for Electron builds.
// Layer: Desktop IPC + ChatGPT upload bridge
// Depends on: Codex auth discovery, Electron net uploads, and the shared server voice contract.

import { signalOwnedChildProcess, spawnProcess } from "@synara/shared/processRuntime";

import { app, ipcMain } from "electron";
import type {
  ServerVoiceTranscriptionInput,
  ServerVoiceTranscriptionResult,
} from "@synara/contracts";
import {
  SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES,
  SERVER_VOICE_TRANSCRIPTION_MAX_CLIP_DURATION_MS,
} from "@synara/contracts";
import {
  CHATGPT_VOICE_TRANSCRIPTION_URL,
  requestChatGptVoiceTranscription,
} from "@synara/shared/chatGptVoiceTranscription";
import {
  decodeOutboundJson,
  decodeOutboundText,
  type OutboundHttpResponse,
} from "@synara/shared/outboundHttp";
import { SERVER_TRANSCRIBE_VOICE_CHANNEL } from "./ipcChannels";
import type { DesktopVoiceTranscriptionWireInput } from "./ipcWireCodec";

// --- Input validation ------------------------------------------------------

function normalizeVoiceBase64(value: string): string | null {
  const normalized = value.trim().replace(/\s+/g, "");
  return normalized.length > 0 ? normalized : null;
}

function isLikelyVoiceBase64(value: string): boolean {
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function isLikelyWavBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WAVE"
  );
}

function decodeDesktopVoiceAudio(input: DesktopVoiceTranscriptionWireInput): Buffer {
  if (input.mimeType !== "audio/wav") {
    throw new Error("Only WAV audio is supported for voice transcription.");
  }
  if (input.sampleRateHz !== 24_000) {
    throw new Error("Voice transcription requires 24 kHz mono WAV audio.");
  }
  if (input.durationMs <= 0) {
    throw new Error("Voice messages must include a positive duration.");
  }
  if (input.durationMs > SERVER_VOICE_TRANSCRIPTION_MAX_CLIP_DURATION_MS) {
    throw new Error("Voice messages are limited to 120 seconds.");
  }

  let audioBuffer: Buffer;
  if (input.audioBytes instanceof Uint8Array) {
    if (input.audioBytes.byteLength === 0) {
      throw new Error("The recorded audio could not be decoded.");
    }
    if (input.audioBytes.byteLength > SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES) {
      throw new Error("Voice messages are limited to 10 MB.");
    }
    audioBuffer = Buffer.from(
      input.audioBytes.buffer,
      input.audioBytes.byteOffset,
      input.audioBytes.byteLength,
    );
  } else {
    const normalizedBase64 =
      typeof input.audioBase64 === "string" ? normalizeVoiceBase64(input.audioBase64) : null;
    if (!normalizedBase64 || !isLikelyVoiceBase64(normalizedBase64)) {
      throw new Error("The recorded audio could not be decoded.");
    }

    audioBuffer = Buffer.from(normalizedBase64, "base64");
    if (!audioBuffer.length || audioBuffer.toString("base64") !== normalizedBase64) {
      throw new Error("The recorded audio could not be decoded.");
    }
    if (audioBuffer.length > SERVER_VOICE_TRANSCRIPTION_MAX_AUDIO_BYTES) {
      throw new Error("Voice messages are limited to 10 MB.");
    }
  }
  if (!isLikelyWavBuffer(audioBuffer)) {
    throw new Error("The recorded audio is not a valid WAV file.");
  }

  return audioBuffer;
}

function readNonEmptyString(value: unknown): string | null {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized.length > 0 ? normalized : null;
}

// --- Auth discovery --------------------------------------------------------

const VOICE_DISCOVERY_FORCE_KILL_MS = 1_000;
const VOICE_DISCOVERY_EXIT_DEADLINE_MS = 2_000;

/** The part of a spawned discovery child that teardown needs. */
export interface VoiceDiscoveryChild {
  readonly pid?: number | undefined;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  kill(signal?: NodeJS.Signals): unknown;
  once(event: "exit" | "close", listener: () => void): unknown;
}

/**
 * Stops one auth-discovery child and waits for it to exit. An npm-installed
 * Codex is a `.cmd` shim on Windows, so only the owned-tree signal reaches the
 * node process behind cmd.exe; signalling the wrapper would leave it running
 * once per voice message.
 */
export async function stopVoiceDiscoveryChild(
  child: VoiceDiscoveryChild,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise<void>((resolve) => {
    child.once("exit", resolve);
    child.once("close", resolve);
  });
  signalOwnedChildProcess(child, "SIGTERM", platform);

  const forceKill = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      signalOwnedChildProcess(child, "SIGKILL", platform);
    }
  }, VOICE_DISCOVERY_FORCE_KILL_MS);
  forceKill.unref();

  // A discovery child that never reports exit must not hold the voice message open.
  const deadline = new Promise<void>((resolve) => {
    setTimeout(resolve, VOICE_DISCOVERY_EXIT_DEADLINE_MS).unref();
  });
  await Promise.race([exited, deadline]);
  clearTimeout(forceKill);
}

async function resolveDesktopVoiceAuth(
  cwd: string,
): Promise<{ token: string; transcriptionUrl: string }> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess("codex", ["app-server"], {
      cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      requireExecutable: true,
    });

    let settled = false;
    let stdoutBuffer = "";
    let stopping: Promise<void> | null = null;
    // The handshake result waits for the child's exit, so a stopped voice
    // message leaves no app-server process behind.
    const stopDiscovery = (): Promise<void> => (stopping ??= stopVoiceDiscoveryChild(child));
    const rejectOnce = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      void stopDiscovery().then(() => reject(error));
    };
    const resolveOnce = (value: { token: string; transcriptionUrl: string }) => {
      if (settled) {
        return;
      }
      settled = true;
      void stopDiscovery().then(() => resolve(value));
    };
    const send = (payload: Record<string, unknown>) => {
      if (!settled && child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(payload)}\n`);
      }
    };

    child.once("error", (error) => {
      rejectOnce(new Error(`Could not start Codex auth discovery: ${error.message}`));
    });
    child.once("close", (code, signal) => {
      if (!settled) {
        rejectOnce(
          new Error(
            `Codex auth discovery exited before the handshake completed (code=${code ?? "null"}, signal=${signal ?? "null"}).`,
          ),
        );
      }
    });
    child.stderr.on("data", () => {
      // Ignore stderr noise from the discovery process; the JSON-RPC result is authoritative.
    });
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString();
      const lines = stdoutBuffer.split(/\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(line) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (message.id === 1) {
          send({ jsonrpc: "2.0", method: "initialized", params: {} });
          send({
            jsonrpc: "2.0",
            id: 2,
            method: "getAuthStatus",
            params: { includeToken: true, refreshToken: true },
          });
          continue;
        }

        if (message.id !== 2) {
          continue;
        }

        const result =
          typeof message.result === "object" && message.result !== null
            ? (message.result as Record<string, unknown>)
            : null;
        const authMethod = readNonEmptyString(result?.authMethod);
        const token = readNonEmptyString(result?.authToken);
        if (!token) {
          rejectOnce(
            new Error("No ChatGPT session token is available. Sign in to ChatGPT in Codex."),
          );
          return;
        }
        if (authMethod !== "chatgpt" && authMethod !== "chatgptAuthTokens") {
          rejectOnce(
            new Error("Voice transcription requires a ChatGPT-authenticated Codex session."),
          );
          return;
        }

        resolveOnce({
          token,
          transcriptionUrl:
            readNonEmptyString(result?.transcriptionUrl) ?? CHATGPT_VOICE_TRANSCRIPTION_URL,
        });
      }
    });

    setTimeout(() => {
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          clientInfo: {
            name: "synara-desktop",
            title: "Synara Desktop",
            version: app.getVersion(),
          },
          capabilities: { experimentalApi: true },
        },
      });
    }, 100);

    setTimeout(() => {
      rejectOnce(new Error("Timed out while reading ChatGPT auth from Codex."));
    }, 10_000).unref();
  });
}

// --- Network upload --------------------------------------------------------

export async function requestDesktopVoiceTranscription(input: {
  readonly audioBuffer: Buffer;
  readonly mimeType: string;
  readonly token: string;
  readonly transcriptionUrl: string;
}): Promise<OutboundHttpResponse> {
  return requestChatGptVoiceTranscription({
    audio: input.audioBuffer,
    mimeType: input.mimeType,
    token: input.token,
    transcriptionUrl: input.transcriptionUrl,
  });
}

function readVoiceResponseErrorMessage(statusCode: number, body: string): string {
  try {
    const payload = JSON.parse(body) as { error?: { message?: unknown }; message?: unknown };
    const providerMessage =
      readNonEmptyString(payload.error?.message) ?? readNonEmptyString(payload.message);
    if (providerMessage) {
      return providerMessage;
    }
  } catch {
    // Fall back to a status-based message when the upstream body is not JSON.
  }

  if (statusCode === 401) {
    return "Your ChatGPT login has expired. Sign in again.";
  }
  if (statusCode === 403) {
    return "ChatGPT rejected the transcription request. Your Codex login is present, but this desktop upload was forbidden.";
  }

  return `Transcription failed with status ${statusCode}.`;
}

// --- IPC entrypoint --------------------------------------------------------

async function transcribeVoiceViaDesktopBridge(
  input: DesktopVoiceTranscriptionWireInput,
): Promise<ServerVoiceTranscriptionResult> {
  const audioBuffer = decodeDesktopVoiceAudio(input);
  const auth = await resolveDesktopVoiceAuth(input.cwd?.trim() || process.cwd());
  const response = await requestDesktopVoiceTranscription({
    audioBuffer,
    mimeType: input.mimeType,
    token: auth.token,
    transcriptionUrl: auth.transcriptionUrl,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(readVoiceResponseErrorMessage(response.status, decodeOutboundText(response)));
  }

  const payload = decodeOutboundJson(response, { maxDepth: 16, maxNodes: 1_000 }) as {
    text?: unknown;
    transcript?: unknown;
  };
  const text = readNonEmptyString(payload.text) ?? readNonEmptyString(payload.transcript);
  if (!text) {
    throw new Error("The transcription response did not include any text.");
  }

  return { text };
}

export function registerDesktopVoiceTranscriptionHandler(): void {
  ipcMain.removeHandler(SERVER_TRANSCRIBE_VOICE_CHANNEL);
  ipcMain.handle(
    SERVER_TRANSCRIBE_VOICE_CHANNEL,
    async (_event, input: DesktopVoiceTranscriptionWireInput) =>
      transcribeVoiceViaDesktopBridge(input),
  );
}
