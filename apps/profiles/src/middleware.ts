import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// /_next is shared by both apps and Next reserves it, so assets resolve local-first via a guarded self-probe;
// the x-asset-probe header stops re-entry.
const marketingOrigin = process.env.MARKETING_ORIGIN;
const PROBE_HEADER = "x-asset-probe";

export async function middleware(request: NextRequest) {
  if (!marketingOrigin) return NextResponse.next();
  if (request.headers.get(PROBE_HEADER)) return NextResponse.next();
  const { pathname, search } = request.nextUrl;

  if (
    pathname === "/profiles-sitemap.xml" ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/%40")
  ) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/_next/")) {
    const probe = await fetch(new URL(pathname + search, request.url), {
      method: "HEAD",
      headers: { [PROBE_HEADER]: "1" },
    }).catch(() => null);
    if (probe?.ok) return NextResponse.next();
    return NextResponse.rewrite(new URL(`${pathname}${search}`, marketingOrigin));
  }

  return NextResponse.rewrite(new URL(`${pathname}${search}`, marketingOrigin));
}

export const config = {
  matcher: ["/((?!favicon.ico).*)"],
};
