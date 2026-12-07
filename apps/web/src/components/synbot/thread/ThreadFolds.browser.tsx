import "../../../index.css";
import "../kit/holobot.css";
import "./thread.css";

import { ProjectId, ThreadId, type TurnId } from "@synara/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page, userEvent } from "vitest/browser";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { EMPTY_SYNBOT_DATA } from "~/synbot/synbotState.logic";
import { useSynbotStore } from "~/synbot/synbotStore";
import { makeBot } from "~/synbot/synbotTestFixtures";
import type { WorkLogEntry } from "~/workLog";

import { HandoffGroup, TurnFoldRow } from "./ThreadFolds";
import type { TurnFold } from "./turnFolds";

const frontend = makeBot({
  id: ProjectId.makeUnsafe("frontend"),
  name: "Frontend",
  threadId: ThreadId.makeUnsafe("thread-frontend"),
  mascot: { shape: "clover", color: "#2f7bf5" },
});

const step = (id: string, label: string, extra: Partial<WorkLogEntry> = {}): WorkLogEntry => ({
  id,
  turnId: "t1" as TurnId,
  createdAt: "2026-12-06T10:00:00.000Z",
  label,
  toolTitle: label,
  tone: "tool",
  ...extra,
});

const steps = [
  step("s1", "Read package.json"),
  step("s2", "Ran the tests", { toolStatus: "failed" }),
  step("s3", "Edited the config"),
];

const fold: TurnFold = {
  key: "fold:t1",
  turnId: "t1" as TurnId,
  steps,
  trouble: [steps[1]!],
  header: {
    elapsed: "29s",
    endedAt: "2026-12-06T10:00:29.000Z",
    outcome: "completed",
    reason: null,
    resumedBy: null,
  },
};

afterEach(() => {
  useSynbotStore.setState(useSynbotStore.getInitialState(), true);
});

describe("TurnFoldRow", () => {
  it("folds a finished turn's steps into one line, its failed step still in view", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await render(
      <QueryClientProvider client={queryClient}>
        <div className="hb">
          <TurnFoldRow
            fold={fold}
            threadId={ThreadId.makeUnsafe("thread-frontend")}
            onExpandImage={() => undefined}
          />
        </div>
      </QueryClientProvider>,
    );
    const line = page.getByRole("button", { name: "Worked for 29s · 3 steps" });
    await expect.element(line).toHaveAttribute("aria-expanded", "false");
    await expect.element(page.getByText("Ran the tests")).toBeVisible();
    expect(page.getByText("Read package.json").elements()).toHaveLength(0);

    await userEvent.click(line);
    await expect.element(line).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByText("Read package.json")).toBeVisible();
    await expect.element(page.getByText("Edited the config")).toBeVisible();
    // Open, the failed step shows once, in its place.
    expect(page.getByText("Ran the tests").elements()).toHaveLength(1);
  });
});

describe("HandoffGroup", () => {
  it("folds hand-off lines into one marker that opens them", async () => {
    useSynbotStore.setState({
      status: "ready",
      error: null,
      data: { ...EMPTY_SYNBOT_DATA, bots: [frontend] },
    });
    await render(
      <div className="hb">
        <HandoffGroup count={3} botIds={[frontend.id]}>
          <p>Messaged Frontend · Finished</p>
          <p>Message from Frontend</p>
          <p>Messaged Frontend · Working</p>
        </HandoffGroup>
      </div>,
    );
    const marker = page.getByRole("button", { name: "3 messages with Frontend" });
    await expect.element(marker).toBeVisible();
    expect(page.getByText("Message from Frontend").elements()).toHaveLength(0);

    await userEvent.click(marker);
    await expect.element(page.getByText("Message from Frontend")).toBeVisible();
    await expect.element(page.getByText("Messaged Frontend · Working")).toBeVisible();
  });

  it("counts the bots when there are more than one", async () => {
    await render(
      <div className="hb">
        <HandoffGroup count={2} botIds={[frontend.id, null]}>
          <p>Line</p>
        </HandoffGroup>
      </div>,
    );
    await expect
      .element(page.getByRole("button", { name: "2 messages with 2 bots" }))
      .toBeVisible();
  });
});
