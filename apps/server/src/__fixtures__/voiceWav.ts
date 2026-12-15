// 250 ms of silent 16-bit mono PCM at 24 kHz, with the composer's RIFF layout.
export const VOICE_WAV_FIXTURE = Buffer.concat([
  Buffer.from(
    "52494646042f000057415645666d74201000000001000100c05d000080bb00000200100064617461e02e0000",
    "hex",
  ),
  Buffer.alloc(12000),
]);
