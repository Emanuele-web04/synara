// FILE: voiceTranscription.test.ts
// Purpose: Verifies ChatGPT-session voice transcription behavior without contacting OpenAI.
// Layer: Server test
// Exports: Vitest cases
// Depends on: voiceTranscription utility and mocked fetch responses.

import type { ServerVoiceTranscriptionInput } from "@synara/contracts";
import { outboundHttp, type OutboundHttpResponse } from "@synara/shared/outboundHttp";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VOICE_WAV_FIXTURE } from "./__fixtures__/voiceWav";
import {
  decodeVoiceAudio,
  validateBinaryVoiceAudio,
  transcribeVoiceWithChatGptSession,
} from "./voiceTranscription";

const WAV_BASE64 = VOICE_WAV_FIXTURE.toString("base64");

const baseRequest: ServerVoiceTranscriptionInput = {
  provider: "codex",
  cwd: "/tmp/project",
  mimeType: "audio/wav",
  sampleRateHz: 24_000,
  durationMs: 250,
  audioBase64: WAV_BASE64,
};

function outboundJson(body: unknown, status = 200): OutboundHttpResponse {
  return {
    status,
    headers: new Headers({ "content-type": "application/json" }),
    body: new TextEncoder().encode(JSON.stringify(body)),
    url: "https://chatgpt.com/backend-api/transcribe",
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("voice WAV validation", () => {
  it.each([4, 8, 16, 20, 22, 24, 28, 32, 34, 40])(
    "rejects invalid header field at byte %i on both transports",
    (offset) => {
      const wav = Buffer.from(VOICE_WAV_FIXTURE);
      wav[offset] = wav[offset]! ^ 1;
      expect(() => validateBinaryVoiceAudio(wav, baseRequest)).toThrow("valid WAV");
      expect(() =>
        decodeVoiceAudio({ ...baseRequest, audioBase64: wav.toString("base64") }),
      ).toThrow("valid WAV");
    },
  );
  it("checks actual duration and handles a padded ancillary chunk", () => {
    const wav = Buffer.concat([VOICE_WAV_FIXTURE, Buffer.from("4a554e4b010000000000", "hex")]);
    wav.writeUInt32LE(wav.length - 8, 4);
    expect(() => validateBinaryVoiceAudio(wav, baseRequest)).not.toThrow();
    expect(() => validateBinaryVoiceAudio(wav, { ...baseRequest, durationMs: 1 })).toThrow(
      "valid WAV",
    );
    expect(() => validateBinaryVoiceAudio(wav.subarray(0, -1), baseRequest)).toThrow("valid WAV");
  });
});

describe("transcribeVoiceWithChatGptSession", () => {
  it("uses the ChatGPT transcription backend", async () => {
    const request = vi
      .spyOn(outboundHttp, "request")
      .mockResolvedValue(outboundJson({ text: "hello" }));

    await transcribeVoiceWithChatGptSession({
      request: baseRequest,
      resolveAuth: async () => ({ token: "chatgpt-token" }),
    });

    const outbound = request.mock.calls[0]?.[0];
    expect(outbound?.url).toBe("https://chatgpt.com/backend-api/transcribe");
    expect(new TextDecoder().decode(outbound?.body as Uint8Array)).not.toContain('name="model"');
  });

  it("refreshes the ChatGPT session once when the upload is unauthorized", async () => {
    const request = vi
      .spyOn(outboundHttp, "request")
      .mockResolvedValueOnce(outboundJson({}, 401))
      .mockResolvedValueOnce(outboundJson({ text: "hello" }));
    const resolveAuth = vi.fn(async (refreshToken: boolean) => ({
      token: refreshToken ? "fresh-chatgpt-token" : "stale-chatgpt-token",
    }));

    await transcribeVoiceWithChatGptSession({
      request: baseRequest,
      resolveAuth,
    });

    expect(resolveAuth).toHaveBeenNthCalledWith(1, false);
    expect(resolveAuth).toHaveBeenNthCalledWith(2, true);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("rejects a provider-returned transcription origin before forwarding the token", async () => {
    await expect(
      transcribeVoiceWithChatGptSession({
        request: baseRequest,
        resolveAuth: async () => ({
          token: "chatgpt-token",
          transcriptionUrl: "https://attacker.example/transcribe",
        }),
      }),
    ).rejects.toThrow(/not allowed/u);
  });
});
