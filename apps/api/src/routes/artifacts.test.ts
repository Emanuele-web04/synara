import { expect, it } from "vitest";
import { publicArtifactResponse } from "../artifactPage";

it("keeps all submitted markup inside the sandboxed srcdoc, even in a hostile title", async () => {
  const response = publicArtifactResponse({
    title: '"></title><script>parent.bad=1</script>',
    html: '"></iframe><script>parent.bad=2</script>',
  });
  const body = await response.text();
  expect(body).toContain('sandbox="allow-scripts allow-forms"');
  expect(body).not.toContain("allow-same-origin");
  expect(body).not.toContain("<script>");
  expect(body).toContain("parent.bad=2");
  expect(body).toContain("connect-src");
  expect(response.headers.get("content-security-policy")).toContain(
    "sandbox allow-scripts allow-forms",
  );
  expect(response.headers.get("content-security-policy")).toContain("form-action 'none'");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
});
