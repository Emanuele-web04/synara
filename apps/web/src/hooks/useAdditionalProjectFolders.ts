import { findProjectFolderProblem } from "@synara/shared/projectFolders";
import { useState } from "react";
import { useTranslation } from "~/i18n";

export function useAdditionalProjectFolders(input: {
  readonly primary: string;
  readonly initial?: ReadonlyArray<string>;
  /** Why a folder cannot join the project, or null after a clean change. */
  readonly onProblem: (problem: string | null) => void;
}) {
  const { t } = useTranslation();
  const [additionalFolders, setAdditionalFolders] = useState<ReadonlyArray<string>>(
    input.initial ?? [],
  );

  // Adds a folder after the others, refusing duplicates and nested folders up front.
  const addFolder = (folder: string): boolean => {
    const candidate = folder.trim();
    if (!candidate) return false;
    if (candidate !== folder) {
      input.onProblem(t("workspace:projectFolderPathWhitespaceUnsupported"));
      return false;
    }
    const problem = findProjectFolderProblem([input.primary, ...additionalFolders, candidate]);
    if (problem) {
      input.onProblem(problem);
      return false;
    }
    setAdditionalFolders((current) => [...current, candidate]);
    input.onProblem(null);
    return true;
  };

  const removeFolder = (index: number) => {
    setAdditionalFolders((current) => current.filter((_, candidate) => candidate !== index - 1));
    input.onProblem(null);
  };

  return { additionalFolders, setAdditionalFolders, addFolder, removeFolder };
}
