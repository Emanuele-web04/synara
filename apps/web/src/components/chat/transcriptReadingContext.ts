import { createContext, type RefObject } from "react";

export interface TranscriptReadingPosition {
  readonly rowId: string;
  readonly viewOffset: number;
}

export const TranscriptReadingContext = createContext<{
  initial: TranscriptReadingPosition | undefined;
  pending: RefObject<boolean>;
  save: (position: TranscriptReadingPosition | null) => void;
} | null>(null);
