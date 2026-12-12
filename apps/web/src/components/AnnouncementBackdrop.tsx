// FILE: AnnouncementBackdrop.tsx
// Purpose: Warm orange hero backdrop for announcement sheets (product analytics
//          and publishing websites), drawn in code: blurred SVG waves with a light grain.
// Layer: Web UI
// Exports: AnnouncementBackdrop, DEVICE_SHADOW_CLASS_NAME

import { useId } from "react";

export const DEVICE_SHADOW_CLASS_NAME = "drop-shadow-[0_18px_22px_rgba(110,35,0,0.35)]";

/** Warm orange field with soft, out-of-focus waves; scales to cover the band. */
export function AnnouncementBackdrop() {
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
          <stop offset="0" stopColor="#ffb98a" />
          <stop offset="0.45" stopColor="#ff7a2e" />
          <stop offset="1" stopColor="#c2410c" />
        </linearGradient>
        <linearGradient id={`${id}-wave`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#ff9a52" />
          <stop offset="1" stopColor="#e25505" />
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
        <ellipse cx="120" cy="34" rx="220" ry="64" fill="#ffe6d2" opacity="0.7" />
        <path
          d="M-40 150 C 80 92, 200 214, 320 142 S 520 92, 560 132 V 320 H -40 Z"
          fill={ref("wave")}
          opacity="0.9"
        />
        <path
          d="M-20 118 C 120 58, 262 170, 500 88"
          fill="none"
          stroke="#fff3ea"
          strokeWidth="26"
          strokeLinecap="round"
          opacity="0.45"
        />
        <path
          d="M-40 214 C 100 168, 230 256, 370 206 S 520 176, 560 196 V 320 H -40 Z"
          fill="#b83a06"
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
