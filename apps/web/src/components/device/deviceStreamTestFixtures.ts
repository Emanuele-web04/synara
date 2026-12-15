export const RECORDED_DEVICE_CODEC_CONFIG_SEQUENCES = [
  1, 121, 123, 244, 246, 367, 488, 490, 611, 613, 733, 736, 857, 977, 980, 1100, 1102,
] as const;

export const RECORDED_DEVICE_LAST_SEQUENCE = 1216;

export interface RecordedDeviceFrameShape {
  readonly sequence: number;
  readonly keyframe: boolean;
  readonly codecConfig: boolean;
}

export function recordedDeviceStreamShape(): RecordedDeviceFrameShape[] {
  const configs = new Set<number>(RECORDED_DEVICE_CODEC_CONFIG_SEQUENCES);
  const frames: RecordedDeviceFrameShape[] = [];
  for (let sequence = 1; sequence <= RECORDED_DEVICE_LAST_SEQUENCE; sequence += 1) {
    frames.push({
      sequence,
      codecConfig: configs.has(sequence),
      keyframe: configs.has(sequence - 1),
    });
  }
  return frames;
}
