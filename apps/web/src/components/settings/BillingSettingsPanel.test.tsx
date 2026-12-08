// FILE: BillingSettingsPanel.test.tsx
// Purpose: The plan section of Usage & limits belongs to a signed-in account,
// so it has three honest states and the rail has one. A status read that has
// not answered (pending at launch, or failed after a wake) is not a sign-out:
// offering "Sign in to subscribe" there tells a signed-in person their session
// is gone. Only the server's own `signed-out` gets that row.
// Layer: Web settings feature unit tests (static markup, no browser).

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  account: {} as Record<string, unknown>,
}));

vi.mock("~/hooks/useAccount", () => ({ useAccount: () => fixture.account }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

import { BillingSettingsPanel } from "./BillingSettingsPanel";

function render(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BillingSettingsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fixture.account = {};
});

describe("billing panel account states", () => {
  it("asks the person to wait while the account read is still unanswered", () => {
    fixture.account = { status: null, statusPending: true, signedOut: false, me: null };
    const markup = render();
    expect(markup).toContain("Checking your account");
    expect(markup).not.toContain("Sign in to subscribe");
  });

  it("says the account is unavailable when the read failed, without offering a sign-in", () => {
    fixture.account = {
      status: null,
      statusUnavailable: true,
      signedOut: false,
      me: null,
    };
    const markup = render();
    expect(markup).toContain("Your account is unavailable");
    expect(markup).not.toContain("Sign in to subscribe");
  });

  it("offers the sign-in when the server answered signed-out", () => {
    fixture.account = {
      status: { state: "signed-out" },
      statusPending: false,
      statusUnavailable: false,
      signedOut: true,
      me: null,
    };
    const markup = render();
    expect(markup).toContain("Sign in to subscribe");
    expect(markup).not.toContain("Checking your account");
  });
});
