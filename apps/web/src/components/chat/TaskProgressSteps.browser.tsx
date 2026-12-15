import "../../index.css";

import { afterEach, expect, it } from "vitest";
import { cleanup, render } from "vitest-browser-react";

import { TaskListCard } from "./TaskListCard";

afterEach(async () => {
  await cleanup();
});

it("aligns the step indicator and index with the first line of step text", async () => {
  const screen = await render(
    <TaskListCard
      label="0 of 3 tasks"
      tasks={[
        { task: "Short step", status: "inProgress" },
        { task: "Single line task", status: "pending" },
        {
          task: "A much longer task description that wraps across multiple lines so the leading indicator stays pinned to the first line",
          status: "completed",
        },
      ]}
    />,
  );

  const card = screen.container.querySelector<HTMLElement>('[data-task-list-card="true"]')!;
  expect(card).not.toBeNull();

  const rows = Array.from(card.querySelectorAll<HTMLLIElement>("ol > li"));
  expect(rows).toHaveLength(3);

  // Single-line row: indicator + index must align cleanly with the text line.
  const singleLineRow = rows[1]!;
  const singlePrefixRect = singleLineRow
    .querySelector<HTMLDivElement>(":scope > div")!
    .getBoundingClientRect();
  const singleLabelRect = singleLineRow
    .querySelector<HTMLParagraphElement>(":scope > p")!
    .getBoundingClientRect();
  expect(Math.abs(singlePrefixRect.top - singleLabelRect.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(singlePrefixRect.bottom - singleLabelRect.bottom)).toBeLessThanOrEqual(1);

  // Multi-line row: indicator + index must align with the top of the first line.
  const multiLineRow = rows[2]!;
  const multiPrefixRect = multiLineRow
    .querySelector<HTMLDivElement>(":scope > div")!
    .getBoundingClientRect();
  const multiLabelRect = multiLineRow
    .querySelector<HTMLParagraphElement>(":scope > p")!
    .getBoundingClientRect();
  expect(Math.abs(multiPrefixRect.top - multiLabelRect.top)).toBeLessThanOrEqual(1);
  expect(multiLabelRect.height).toBeGreaterThan(multiPrefixRect.height);
});
