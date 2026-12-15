import "../../index.css";
import { ProjectId } from "@synara/contracts";
import { createRef } from "react";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import type { ComposerTrigger } from "~/composer-logic";
import { makeMate } from "~/mates/matesTestFixtures";
import { PointAskComposer } from "~/pointAsk/PointAskComposer";

vi.mock("~/pointAsk/usePointAskMenu", () => ({
  usePointAskMenu: (_mate: unknown, trigger: ComposerTrigger | null) => ({
    discovery: { isLocalFolderBrowserOpen: false, isComposerMenuLoading: false },
    items:
      trigger?.kind === "mention"
        ? [
            {
              type: "recipient",
              id: "recipient:a",
              label: "Piper",
              mate: makeMate({ id: ProjectId.makeUnsafe("mate-piper"), name: "Piper" }),
            },
            {
              type: "thread",
              id: "thread:a",
              label: "Piper",
              provider: "codex",
              mention: { name: "Piper", path: "thread://a" },
            },
          ]
        : trigger
          ? [
              {
                type: "skill",
                id: "skill:edit",
                label: "copy-editing",
                skill: { name: "copy-editing", path: "/skills/edit" },
              },
            ]
          : [],
  }),
}));

it.each([
  { pick: "recipient", move: "", token: "" },
  { pick: "chat", move: "{ArrowDown}", token: "@Piper " },
])(
  "keeps the skill and draft when selecting the same-named $pick",
  async ({ pick, move, token }) => {
    const inputRef = createRef<HTMLInputElement>();
    const onAsk = vi.fn().mockResolvedValue(false);
    const onSelectMate = vi.fn();
    const view = await render(
      <PointAskComposer
        mate={makeMate()}
        inputRef={inputRef}
        leading={null}
        placeholder="Ask"
        holdSend={false}
        onAsk={onAsk}
        onSelectMate={onSelectMate}
      />,
    );
    try {
      inputRef.current?.focus();
      await userEvent.keyboard(`/copy{Enter}@Pip${move}{Enter}Draft a reply`);
      if (pick === "recipient") {
        expect(onSelectMate).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ name: "Piper" }),
        );
      } else {
        expect(onSelectMate).not.toHaveBeenCalled();
      }
      expect(onAsk).not.toHaveBeenCalled();
      const question = `/copy-editing ${token}Draft a reply`;
      expect(inputRef.current?.value).toBe(question);
      await userEvent.keyboard("{Enter}");
      expect(onAsk).toHaveBeenCalledExactlyOnceWith({
        question,
        skills: [{ name: "copy-editing", path: "/skills/edit" }],
        mentions: pick === "chat" ? [{ name: "Piper", path: "thread://a" }] : [],
      });
      // A rejected send keeps the full draft.
      expect(inputRef.current?.value).toBe(question);
    } finally {
      await view.unmount();
    }
  },
);
