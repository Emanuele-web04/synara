// Cloudflare can refuse a healthy request with an HTML 403 page; CLIs surface only text, so its markers show the login is fine.
const CLOUDFLARE_PAGE_PATTERN = /cloudflare|attention required|just a moment/i;
const HTTP_403_PATTERN = /\b403\b/;

export const PROVIDER_EDGE_BLOCKED_ERROR_CODE = "edge_blocked";

export function isProviderEdgeBlockedText(text: string): boolean {
  return HTTP_403_PATTERN.test(text) && CLOUDFLARE_PAGE_PATTERN.test(text);
}
