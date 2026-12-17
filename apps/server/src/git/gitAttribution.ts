export const PULL_REQUEST_ATTRIBUTION_FOOTER = "Created with [Synara](https://www.trysynara.com/)";

const PULL_REQUEST_FOOTER_PATTERN =
  /^created with (?:synara|\[synara\]\(https?:\/\/(?:www\.)?trysynara\.com\/?\))$/i;

export function appendPullRequestAttribution(body: string): string {
  if (body.split(/\r?\n/).some((line) => PULL_REQUEST_FOOTER_PATTERN.test(line.trim()))) {
    return body;
  }
  const trimmed = body.trimEnd();
  return trimmed.length > 0
    ? `${trimmed}\n\n${PULL_REQUEST_ATTRIBUTION_FOOTER}`
    : PULL_REQUEST_ATTRIBUTION_FOOTER;
}
