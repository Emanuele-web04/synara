import { buildHtmlFilePreviewDocument } from "@synara/shared/htmlFilePreview";
import { html } from "hono/html";

// Hono escapes both title and srcdoc. Never serve a submitted document directly
// from the account origin. Even the scriptless outer page has an opaque origin.
export function publicArtifactResponse(site: { title: string; html: string }) {
  const page = html`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${site.title}</title>
    <style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style></head>
    <body><iframe title="${site.title}" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer"
      srcdoc="${buildHtmlFilePreviewDocument(site.html)}"></iframe></body></html>`;
  return new Response(String(page), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      "Content-Security-Policy":
        "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-src about:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
