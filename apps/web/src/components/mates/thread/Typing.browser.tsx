import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { makeMate } from "~/mates/matesTestFixtures";
import { Typing } from "./Typing";

const mate = makeMate();
const label = () => document.querySelector(".typing__doing")?.textContent;
const advance = (ms: number) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("fills the first quiet seconds and immediately yields to actual activity", async () => {
  const view = await render(<Typing mate={mate} step={null} />);
  expect(label()).toBe("Reading your message");
  await advance(1300);
  expect(label()).toBe("Reviewing the context");
  await advance(2200);
  expect(label()).toBe("Working on your request");
  await advance(2500);
  expect(label()).toBe("Working on your request · 6s");
  await advance(1000);
  expect(label()).toBe("Working on your request · 7s");
  await view.rerender(
    <Typing
      mate={mate}
      step="Running the tests"
      activity={{ id: "run", status: "running", progress: 0.45 }}
    />,
  );
  expect(label()).toBe("Running the tests · 45%");
  await advance(10_000);
  expect(label()).toBe("Running the tests · 45%");
  await view.rerender(
    <Typing mate={mate} step="Running the tests" activity={{ id: "run", status: "completed" }} />,
  );
  expect(label()).toBe("Running the tests");
  await advance(1250);
  expect(label()).toBe("Reviewing the result");
  await advance(2350);
  expect(label()).toBe("Preparing a reply");
  await view.rerender(
    <Typing mate={mate} step="Reading README.md" activity={{ id: "read", status: "running" }} />,
  );
  expect(label()).toBe("Reading README.md");
  await view.rerender(
    <Typing mate={mate} step={null} activity={{ id: "read", status: "cancelled" }} />,
  );
  expect(label()).toBe("Preparing a reply");
  await view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for settlement after a message and skips the introduction when work resumes", async () => {
  const view = await render(<Typing mate={mate} step={null} continuing />);
  await advance(300);
  expect(label()).toBeUndefined();
  await advance(50);
  expect(label()).toBe("Working on your request");
  await view.rerender(
    <Typing mate={mate} step="Running the tests" activity={{ id: "test", status: "running" }} />,
  );
  expect(label()).toBe("Running the tests");
  await advance(6000);
  expect(label()).toBe("Running the tests · 6s");
  await view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves a custom inbox label alone", async () => {
  await render(<Typing face={<span />} step={null} label="Checking the build" />);
  await advance(10_000);
  expect(label()).toBe("Checking the build");
});
