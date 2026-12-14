// FILE: AccountFooterControl.test.tsx
// Purpose: Verifies the rail's account entry point never presents an
// unanswered status read as a sign-out. The local-mode "Sign in" menu belongs
// to an authoritative `{ state: "signed-out" }` only: a read that is still
// pending, or one that failed at launch / on wake / after a network blip,
// keeps the neutral entry point so a stored session is not shown as lost.
// Layer: Web account feature unit tests (static markup, no browser).

import type { AccountMe } from "@synara/contracts";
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
  useRouterState: () => false,
}));

import { AccountFooterControl } from "./AccountFooterControl";

const me: AccountMe = {
  id: "user_ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
  organization: { id: "org_ada", name: "Personal" },
  profile: {
    handle: "ada",
    displayName: "Ada Lovelace",
    avatarColor: "#5A8DEE",
    public: true,
  },
};

function accountButtonLabel(): string {
  const markup = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <AccountFooterControl />
    </QueryClientProvider>,
  );
  const match = /<button[^>]*aria-label="([^"]+)"/u.exec(markup);
  if (!match?.[1]) throw new Error(`No account button in ${markup}`);
  return match[1];
}

beforeEach(() => {
  fixture.account = {};
});

describe("account footer entry point", () => {
  it("shows the signed-in account", () => {
    fixture.account = { me, statusPending: false, statusUnavailable: false, signedOut: false };
    expect(accountButtonLabel()).toBe("Account: Ada Lovelace");
  });

  it("offers the local-mode sign-in menu only for an authoritative signed-out answer", () => {
    fixture.account = { me: null, statusPending: false, statusUnavailable: false, signedOut: true };
    expect(accountButtonLabel()).toBe("Sign in");
  });

  it("keeps a neutral entry point while the status read has not answered", () => {
    fixture.account = { me: null, statusPending: true, statusUnavailable: false, signedOut: false };
    expect(accountButtonLabel()).toBe("Checking your account");
  });

  it("keeps a neutral entry point when the status read failed", () => {
    fixture.account = {
      me: null,
      statusPending: false,
      statusUnavailable: true,
      signedOut: false,
      refetchStatus: vi.fn(async () => undefined),
    };
    expect(accountButtonLabel()).toBe("Account unavailable");
  });
});
