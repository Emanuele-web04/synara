// FILE: AnnouncementBackdrop.tsx
// Purpose: Blurred SVG waves with a light grain for announcement sheets.
// Layer: Web UI
// Exports: AnnouncementBackdrop, DEVICE_SHADOW_CLASS_NAME

import { useId } from "react";

export const DEVICE_SHADOW_CLASS_NAME = "drop-shadow-[0_18px_22px_rgba(110,35,0,0.35)]";

const orange = {
  light: "#ffb98a",
  accent: "#ff7a2e",
  deep: "#c2410c",
  waveStart: "#ff9a52",
  waveEnd: "#e25505",
  glow: "#ffe6d2",
  highlight: "#fff3ea",
  shadow: "#b83a06",
};

export function AnnouncementBackdrop({ colors = orange }: { colors?: typeof orange }) {
  // SVG ids are document-global, so each instance namespaces its own.
  const id = useId().replace(/[^\w-]/g, "");
  const ref = (name: string) => `url(#${id}-${name})`;
  return (
    <svg
      className="absolute inset-0 size-full"
      viewBox="0 0 480 268"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={`${id}-field`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={colors.light} />
          <stop offset="0.45" stopColor={colors.accent} />
          <stop offset="1" stopColor={colors.deep} />
        </linearGradient>
        <linearGradient id={`${id}-wave`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor={colors.waveStart} />
          <stop offset="1" stopColor={colors.waveEnd} />
        </linearGradient>
        <filter id={`${id}-soft`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
        <filter id={`${id}-grain`}>
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.9"
            numOctaves="2"
            stitchTiles="stitch"
          />
          <feColorMatrix type="saturate" values="0" />
        </filter>
      </defs>
      <rect width="480" height="268" fill={ref("field")} />
      <g filter={ref("soft")}>
        <ellipse cx="120" cy="34" rx="220" ry="64" fill={colors.glow} opacity="0.7" />
        <path
          d="M-40 150 C 80 92, 200 214, 320 142 S 520 92, 560 132 V 320 H -40 Z"
          fill={ref("wave")}
          opacity="0.9"
        />
        <path
          d="M-20 118 C 120 58, 262 170, 500 88"
          fill="none"
          stroke={colors.highlight}
          strokeWidth="26"
          strokeLinecap="round"
          opacity="0.45"
        />
        <path
          d="M-40 214 C 100 168, 230 256, 370 206 S 520 176, 560 196 V 320 H -40 Z"
          fill={colors.shadow}
          opacity="0.55"
        />
      </g>
      <rect
        width="480"
        height="268"
        filter={ref("grain")}
        opacity="0.07"
        style={{ mixBlendMode: "overlay" }}
      />
    </svg>
  );
}
