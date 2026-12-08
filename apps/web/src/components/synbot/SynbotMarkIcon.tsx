// FILE: SynbotMarkIcon.tsx
// Purpose: SynBot's mark for the app rail: the main mascot's speech-bubble outline and its two
//          eyes, stroked like the rail's other outline icons.
// Layer: SynBot UI primitive
// Exports: SynbotMarkIcon

/** HoloBot's ghost outline, in its 100 x 100 box (scripts/synbot-mascots/outlines.json). */
const OUTLINE =
  "M47.98 93.7C43.9 93.39 40.68 92.79 37.41 91.74C35.54 91.13 34.31 90.63 32.05 89.56 C28.7 87.96 27.94 87.92 24.89 89.15C20.36 90.98 16.05 91.81 12.85 91.49 C9.55 91.15 7.83 90.2 7.84 88.71C7.84 87.97 8.19 87.21 9.64 84.8 C12.56 79.94 13.47 77.46 13.32 74.67C13.24 73.01 12.82 71.85 11.22 68.84 C8.45 63.61 7.21 60.2 6.47 55.81C6.11 53.67 6 52.24 6 49.79 C6 43.37 7.47 37.38 10.53 31.34C16.21 20.11 26.64 11.5 38.85 7.96 C52.73 3.94 67.44 7.2 78.41 16.71C79.79 17.9 82.17 20.3 83.25 21.58 C89.11 28.52 92.88 37.25 93.81 46.06C93.99 47.81 94.07 52.59 93.93 53.86 C93.7 56.01 93.6 56.74 93.39 57.93C92.13 65.13 88.72 72.33 83.77 78.2 C77.83 85.23 69.74 90.27 60.9 92.43C58.96 92.91 56.43 93.35 54.64 93.53 C53.31 93.67 48.96 93.77 47.98 93.7Z";

export function SynbotMarkIcon({ className }: { readonly className?: string | undefined }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <g transform="translate(0.636 1.091) scale(0.2273)" strokeWidth={1.5 / 0.2273}>
        <path d={OUTLINE} />
        <path d="M0 -7.5V7.5" transform="translate(56.29 38.65) rotate(-29.62)" />
        <path d="M0 -7.5V7.5" transform="translate(76.03 29.99) rotate(-29.52)" />
      </g>
    </svg>
  );
}
