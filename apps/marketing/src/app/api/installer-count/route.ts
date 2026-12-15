import { NextResponse } from "next/server";

import { getInstallerCount } from "@/lib/installerCount";

const ONE_DAY_SECONDS = 24 * 60 * 60;
export const revalidate = 86400;

export async function GET() {
  const count = await getInstallerCount();

  if (count === null) {
    return NextResponse.json(
      { error: "Unable to fetch installer count." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      },
    );
  }

  return NextResponse.json(
    { count },
    {
      headers: {
        "Cache-Control": `public, s-maxage=${ONE_DAY_SECONDS}, stale-while-revalidate=${ONE_DAY_SECONDS}`,
      },
    },
  );
}
