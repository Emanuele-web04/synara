// FILE: MatesIntro.tsx
// Purpose: The one-time "Say hi to your mates" sheet on the Mates page: five mates hop in a wave,
//          left to right, and greet with ^ ^ eyes; Create your first mate opens the editor.
// Layer: Mates UI
// Exports: MatesIntro, MATES_INTRO_STORAGE_KEY
//
// Shown once, to a user whose only mate is SynMate. A user who already made mates is
// acknowledged silently. The sheet is the shared AnnouncementSheet ("feature": capsule actions);
// only the hero is drawn here. The motion is CSS only (matesIntro.css) and holds still under
// reduced motion, where the mates simply stand with happy eyes.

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

/** The line-up, left to right; SynMate in the middle, bigger, hopping highest. */
const LINE_UP: ReadonlyArray<{
  readonly shape: MateMascotShape;
  readonly color: string;
  readonly lead?: true;
}> = [
  { shape: "circle", color: MATE_MASCOT_COLORS[0] },
  { shape: "clover", color: MATE_MASCOT_COLORS[2] },
  { shape: "synara", color: MATE_MASCOT_COLORS[0], lead: true },
  { shape: "drop", color: MATE_MASCOT_COLORS[1] },
  { shape: "star", color: MATE_MASCOT_COLORS[3] },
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
  const state = matesIntroState({ status, mates, seen: storage.seen });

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

/** Five mates in a row on a soft band; each hops 60 ms after the one on its left. */
export function MatesIntroHero() {
  return (
    <div className="mates-intro" data-testid="mates-intro-hero">
      {LINE_UP.map((mate, index) => (
        <div
          key={mate.shape}
          className="mates-intro__mate"
          data-lead={mate.lead ? "" : undefined}
          style={{ "--mates-intro-delay": `${120 + index * 60}ms` } as CSSProperties}
        >
          <div className="mates-intro__hop">
            <MateMascot
              shape={mate.shape}
              color={mate.color}
              size={mate.lead ? 84 : 64}
              mood="happy"
              seed={`intro/${mate.shape}`}
            />
          </div>
          <div className="mates-intro__shadow" />
        </div>
      ))}
    </div>
  );
}
