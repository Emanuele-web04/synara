import "../index.css";

import { afterEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import bootHtml from "../../index.html?raw";
import { useStore } from "../store";
import { SplashScreen } from "./SplashScreen";

afterEach(() => {
  useStore.setState(useStore.getInitialState(), true);
});

it("keeps the boot logo centered and carries the 1.5 second delay across React mount", async () => {
  const boot = new DOMParser().parseFromString(bootHtml, "text/html");
  const style = boot.querySelector("style")!;
  const splash = boot.querySelector<HTMLElement>(".app-boot-splash")!;
  const icon = splash.querySelector("img")!;
  icon.removeAttribute("src");
  document.head.append(style);
  document.body.append(splash);
  try {
    const indicator = splash.querySelector(".app-boot-splash__progress")!;
    const fade = indicator.getAnimations()[0]!;
    fade.pause();
    fade.currentTime = 1499;
    expect(getComputedStyle(indicator).opacity).toBe("0");
    const logoTop = icon.offsetTop;
    fade.currentTime = 1700;
    expect(getComputedStyle(indicator).opacity).toBe("1");
    expect(icon.offsetTop).toBe(logoTop);
    expect(indicator.getBoundingClientRect().top).toBeGreaterThan(
      icon.getBoundingClientRect().bottom,
    );
    splash.remove();

    const screen = await render(<SplashScreen />);
    try {
      const progress = screen.container.querySelector(".app-boot-splash__progress")!;
      const continuation = progress.getAnimations()[0]!;
      expect(continuation.effect?.getTiming().delay).toBe(1500);
      expect(continuation.startTime).toBe(0);
      expect(progress.querySelector('[role="status"]')).not.toBeNull();

      await screen.rerender(<SplashScreen errorMessage="Failed" onRetry={() => {}} />);
      expect(screen.container.querySelector('[role="status"]')).toBeNull();
      expect(screen.container.querySelector("button")).not.toBeNull();
      useStore.setState({ threadsHydrated: true });
      await screen.rerender(<SplashScreen />);
      expect(screen.container.querySelector('[role="status"]')).toBeNull();
    } finally {
      await screen.unmount();
    }
  } finally {
    splash.remove();
    style.remove();
  }
});
