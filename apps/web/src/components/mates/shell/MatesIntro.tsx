import { MATE_MASCOT_COLORS, type MateMascotShape } from "@synara/contracts";
import { Schema } from "effect";
import type { CSSProperties } from "react";
import { useEffect } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";

import { useMatesStore } from "../../../mates/matesStore";
import { AnnouncementSheet } from "../../AnnouncementSheet";
import { useMateEditor } from "../editor/mateEditorStore";
import { MateMascot } from "../kit/Mascot";
import { matesIntroState } from "./matesIntro.logic";
import "./matesIntro.css";

export const MATES_INTRO_STORAGE_KEY = "synara:mates-intro:v1";

const StorageSchema = Schema.Struct({ seen: Schema.Boolean });
const INITIAL_STORAGE: typeof StorageSchema.Type = { seen: false };

type IntroMate = {
  readonly shape: MateMascotShape;
  readonly color: string;
  readonly x: number;
  readonly y: number;
  readonly lead?: true;
};

const RING: ReadonlyArray<IntroMate> = [
  { shape: "synara", color: MATE_MASCOT_COLORS[0], x: 0, y: 0, lead: true },
  { shape: "circle", color: MATE_MASCOT_COLORS[0], x: -78, y: -84 },
  { shape: "star", color: MATE_MASCOT_COLORS[3], x: 78, y: -84 },
  { shape: "drop", color: MATE_MASCOT_COLORS[1], x: 152, y: 0 },
  { shape: "hexagon", color: MATE_MASCOT_COLORS[5], x: 78, y: 84 },
  { shape: "pill", color: MATE_MASCOT_COLORS[6], x: -78, y: 84 },
  { shape: "clover", color: MATE_MASCOT_COLORS[2], x: -152, y: 0 },
];

export function MatesIntro() {
  const { t } = useTranslation();
  const status = useMatesStore((store) => store.status);
  const mates = useMatesStore((store) => store.data.mates);
  const [storage, setStorage] = useLocalStorage(
    MATES_INTRO_STORAGE_KEY,
    INITIAL_STORAGE,
    StorageSchema,
  );
  const editorOpen = useMateEditor((store) => store.open);
  const state = matesIntroState({ status, mates, seen: storage.seen, editorOpen });

  useEffect(() => {
    if (state === "acknowledge") setStorage({ seen: true });
  }, [state, setStorage]);

  return (
    <AnnouncementSheet
      open={state === "show"}
      presentation="feature"
      hero={<MatesIntroHero />}
      title={t("mates:introTitle")}
      description={t("mates:introDescription")}
      dismissLabel={t("mates:introDismiss")}
      confirmLabel={t("mates:introCreate")}
      onDismiss={() => setStorage({ seen: true })}
      onConfirm={() => {
        setStorage({ seen: true });
        useMateEditor.getState().openCreate();
      }}
    />
  );
}

/** The ring hops clockwise, each mate 60 ms after the one before; SynMate jumps last. */
function MatesIntroHero() {
  return (
    <div className="mates-intro" data-testid="mates-intro-hero">
      {RING.map((mate, index) => (
        <div
          key={mate.shape}
          className="mates-intro__mate"
          data-lead={mate.lead ? "" : undefined}
          style={
            {
              "--mates-intro-delay": `${120 + (mate.lead ? RING.length : index) * 60}ms`,
              left: `calc(50% + ${mate.x}px)`,
              top: `calc(50% + ${mate.y}px)`,
            } as CSSProperties
          }
        >
          <div className="mates-intro__hop">
            <MateMascot
              shape={mate.shape}
              color={mate.color}
              size={mate.lead ? 92 : 60}
              mood={mate.lead ? "happy" : "idle"}
              seed={`intro/${mate.shape}`}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
