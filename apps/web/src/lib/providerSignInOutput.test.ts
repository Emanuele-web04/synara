import { describe, expect, it } from "vitest";

import {
  parseProviderSignInOutput,
  readProviderSignInCode,
  stripTerminalControl,
} from "./providerSignInOutput";

const CLAUDE_URL =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=org%3Acreate_api_key+user%3Aprofile&code_challenge=0DphvPw8BPVk&code_challenge_method=S256&state=-l8fvPPdHDoomuutC9gRbVmvrpuCyKRBriqr6AU528";

/** Hard-wraps like a CLI that lays out its own lines at `columns`. */
function wrap(text: string, columns: number): string {
  const lines: string[] = [];
  for (let index = 0; index < text.length; index += columns) {
    lines.push(text.slice(index, index + columns));
  }
  return lines.join("\r\n");
}

describe("parseProviderSignInOutput", () => {
  it("rejoins Claude's hard-wrapped link and notices the code prompt", () => {
    const output = [
      "\u001B[1mOpening browser to sign in…\u001B[22m",
      wrap(`If the browser didn't open, visit: ${CLAUDE_URL}`, 109),
      "Paste code here if prompted > ",
    ].join("\r\n");

    expect(parseProviderSignInOutput(output)).toEqual({ url: CLAUDE_URL, asksForCode: true });
  });

  it("skips Codex's local callback server and takes the sign-in page", () => {
    const signInUrl =
      "https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=FP64";
    const output = [
      "Starting local login server on http://localhost:1455.",
      "If your browser did not open, navigate to this URL to authenticate:",
      "",
      signInUrl,
      "",
      "On a remote or headless machine? Use `codex login --device-auth` instead.",
    ].join("\n");

    expect(parseProviderSignInOutput(output)).toEqual({ url: signInUrl, asksForCode: false });
  });

  it("does not swallow the line after a link that fits on one line", () => {
    const output = "Visit https://example.com/login to continue.\nnext-line-without-spaces";

    expect(parseProviderSignInOutput(output).url).toBe("https://example.com/login");
  });

  it("reports nothing while the login has printed no link yet", () => {
    expect(parseProviderSignInOutput("Starting…\n")).toEqual({ url: null, asksForCode: false });
  });
});

// What `agy login` prints when it cannot open a browser, with its OAuth values shortened.
const AGY_URL =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=agy.apps.googleusercontent.com&code_challenge=Zr4q&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=openid&state=Qm9x";
const AGY_OUTPUT = [
  "Open this link in a browser to log in with Google:",
  "",
  `  ${AGY_URL}`,
  "",
  "Then paste the authorization code, or the full URL of the page you land on, and press Enter:",
].join("\r\n");

describe("Antigravity sign-in", () => {
  it("offers agy's Google link and its code prompt", () => {
    expect(parseProviderSignInOutput(AGY_OUTPUT, "antigravity")).toEqual({
      url: AGY_URL,
      asksForCode: true,
    });
  });

  it("offers the link `agy login` opens itself, which reports back to agy's loopback server", () => {
    const loopback = AGY_URL.replace(
      "https%3A%2F%2Fantigravity.google%2Foauth-callback",
      "http%3A%2F%2Flocalhost%3A57709%2Fauth%2Fcallback",
    );
    const output = [
      "Opening your browser to sign in with Google...",
      "If the browser doesn't open automatically, visit:",
      "",
      `  ${loopback}`,
      "",
      "Waiting for sign-in to complete...",
    ].join("\r\n");

    expect(parseProviderSignInOutput(output, "antigravity")).toEqual({
      url: loopback,
      asksForCode: false,
    });
    const elsewhere = output.replace("localhost%3A57709", "evil.example");
    expect(parseProviderSignInOutput(elsewhere, "antigravity").url).toBeNull();
  });

  it("offers no link until agy has printed Google's page back to its callback", () => {
    const elsewhere = AGY_OUTPUT.replace(AGY_URL, "https://example.com/o/oauth2/auth?x=1");
    const partial = AGY_OUTPUT.replace(AGY_URL, AGY_URL.slice(0, AGY_URL.indexOf("&redirect_uri")));

    expect(parseProviderSignInOutput(elsewhere, "antigravity").url).toBeNull();
    expect(parseProviderSignInOutput(partial, "antigravity").url).toBeNull();
    // Other logins keep taking the first page they print.
    expect(parseProviderSignInOutput(elsewhere).url).toBe("https://example.com/o/oauth2/auth?x=1");
  });

  it.each([
    ["  4/0AVGzR1A-code  ", "4/0AVGzR1A-code"],
    [
      "https://antigravity.google/oauth-callback?code=4%2F0AVG&state=Qm9x",
      "https://antigravity.google/oauth-callback?code=4%2F0AVG&state=Qm9x",
    ],
    ["two words", null],
    ["https://evil.example/oauth-callback?code=4%2F0AVG", null],
    ["https://antigravity.google/oauth-callback?state=Qm9x", null],
    ["4/0AVG\u001B[A", null],
    ["   ", null],
  ])("sends agy %j as %j", (pasted, expected) => {
    expect(readProviderSignInCode("antigravity", pasted)).toBe(expected);
  });

  it("keeps sending other logins' codes as typed, minus control characters", () => {
    expect(readProviderSignInCode("claudeAgent", " abc#def ")).toBe("abc#def");
    expect(readProviderSignInCode("claudeAgent", "abc\tdef")).toBeNull();
  });
});

describe("stripTerminalControl", () => {
  it("drops colors, cursor moves and window-title sequences", () => {
    expect(stripTerminalControl("\u001B]0;claude\u0007\u001B[2K\u001B[32mok\u001B[0m\r\n")).toBe(
      "ok\n",
    );
  });
});
