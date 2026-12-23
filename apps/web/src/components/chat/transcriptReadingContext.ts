import { createContext } from "react";

export interface TranscriptReadingPosition {
  readonly rowId: string;
  readonly viewOffset: number;
}

export const TranscriptReadingContext = createContext<{
  initial: TranscriptReadingPosition | undefined;
  restore: {
    isPending: () => boolean;
    finish: () => void;
  };
  save: (position: TranscriptReadingPosition | null) => void;
} | null>(null);
