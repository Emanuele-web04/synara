// FILE: privacy/page.tsx
// Purpose: Full privacy page — the detailed, honest account of what Synara does
//          (and doesn't do) with your data. Linked from the homepage + footer.
// Layer: App Router page (static)
// Depends on: Navbar, SiteFooter, react-icons/lu
// Note: Claims verified against the synara codebase. Keep them in sync with the
//       app: local workspaces, optional account features, explicit feedback,
//       product analytics choices and Remote diagnostics.

import type { ReactNode } from "react";
import Link from "next/link";
import { LuCheck, LuX, LuArrowDownToLine } from "react-icons/lu";
import Navbar from "@/components/Navbar";
import SiteFooter from "@/components/SiteFooter";
import { SITE_URL, breadcrumbJsonLd, jsonLdScript, pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Privacy — Synara",
  description:
    "Synara's security and privacy boundary: local workspaces, optional account features, product analytics choices and Remote diagnostics.",
  path: "/privacy",
});

const LAST_UPDATED = "December 9, 2026";

const RECEIVED_WHEN_SHARED = [
  "Fixed event names, built-in command categories, connection outcomes and failure categories",
  "A random installation identifier, event identifier and timestamp, independent of login and billing",
  "Your app version, release channel, app surface and platform",
  "Bounded durations and token counts, with fixed provider and mode categories",
  "With host product sharing enabled, daily aggregate executions by catalogued provider/model, requested effort and outcome, with per-field token coverage",
];

const NEVER_COLLECTED = [
  "Your prompts, messages, or chat history",
  "Your code, files, diffs, or repository contents",
  "Your API keys, tokens, or provider credentials",
  "Your name, email, or IP-based location profile",
];

const PRIVACY_JSONLD = [
  {
    "@context": "https://schema.org",
    "@type": "WebPage",
    "@id": `${SITE_URL}/privacy#webpage`,
    name: "Synara privacy",
    url: `${SITE_URL}/privacy`,
    dateModified: "2026-12-09",
    description:
      "Synara privacy details covering local workspaces, optional account features, product analytics choices and Remote diagnostics.",
  },
  breadcrumbJsonLd([
    { name: "Synara", path: "/" },
    { name: "Privacy", path: "/privacy" },
  ]),
];

export default function PrivacyPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[var(--page-bg)] text-[var(--text-primary)]">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: jsonLdScript(PRIVACY_JSONLD) }}
      />
      <Navbar />

      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-10 pb-20 sm:px-6 sm:pt-14">
        <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[var(--text-tertiary)]">
          Privacy
        </p>
        <h1 className="mt-3 text-[1.75rem] font-medium leading-[1.1] tracking-[-0.035em] sm:text-[2.25rem]">
          Private by default. Clear by design.
        </h1>
        <p className="mt-5 text-[14px] leading-[1.7] text-[var(--text-secondary)] sm:text-[15px]">
          Synara stores workspace history on the computer running the workspace. Optional account
          features, connections and mobile access use additional services as described below.
          Product analytics defaults vary by release and platform, and each installation has a local
          sharing switch. Synara Remote also sends technical crash and release diagnostics under
          that switch; Stable sends no release diagnostics. Synara Beta is retired.
        </p>

        <Section title="Where your data lives">
          <p>
            Workspace chats, projects and operational state live in a local SQLite database on the
            host computer. Desktop and mobile clients also keep local history, drafts and caches. A
            connected device can access that host with your authorization. Optional Synara account
            features store profile information, private usage aggregates and saved Inbox recaps in
            our account database on PostgreSQL/Supabase, accessed through our Cloudflare API. These
            saved account records are separate from product analytics.
          </p>
        </Section>

        <Section title="Where your prompts and code go">
          <p>
            The host computer connects <strong>directly</strong> to the provider you chose — Claude,
            Codex, OpenCode, Cursor, Antigravity, Grok, Droid, and so on — using your own existing
            logins. That provider receives the prompts and code needed for the session, governed by{" "}
            <em>their</em> privacy terms. Synara does not proxy normal provider requests through its
            own model service. For managed remote connections, Cloudflare transports chat and file
            traffic between your approved device and the host before the host contacts the provider.
          </p>
        </Section>

        <Section title="Optional accounts and connections">
          <p>
            Local desktop use does not require a Synara account. Signing in enables account features
            and managed device connections. Authentication uses WorkOS; the account API and managed
            tunnels use Cloudflare. Approved devices can access the selected host, including its
            chats and files, through that connection. You can revoke device access. Information you
            choose to publish on your profile is public; saved Inbox recaps are private.
          </p>
        </Section>

        <Section title="Product analytics and Remote diagnostics">
          <p>
            Stable desktop releases after 1.6.5 share limited product analytics by default. Earlier
            Stable releases default to off. Synara Remote from version 1.0.6-remote.18 and the
            native iPhone/iPad apps from build 139 share limited usage data by default. To turn
            sharing off in Stable, open Settings → Privacy and turn off
            <strong> Share product analytics</strong>. Remote and mobile use
            <strong> Share usage and diagnostics</strong>. On Remote desktop this switch also
            controls crash and error diagnostics. Each installation keeps its saved choice.
          </p>
          <p className="mt-6">
            Product events use a random installation identifier independent of your login and
            billing account. These events contribute to installation statistics.
          </p>
          <p className="mt-6">
            If you are signed in and sharing usage data, opening Synara or bringing it to the
            foreground also contributes to our weekly active account count. We count each account
            once across devices over the last seven days. The account service keeps a protected code
            for the account and the UTC hour of the latest opening. The record expires after the
            reporting window or is removed when you delete your account. Turn sharing off in
            Settings to stop this device contributing. We do not use advertising, cross-app tracking
            or data brokers.
          </p>
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            <DataCard
              tone="receive"
              title="When sharing is enabled, we receive"
              items={RECEIVED_WHEN_SHARED}
            />
            <DataCard
              tone="never"
              title="Product analytics never include"
              items={NEVER_COLLECTED}
            />
          </div>
          <p className="mt-6">
            Raw product events are stored in Cloudflare D1 behind an authenticated dashboard and
            scheduled for deletion after 30 days from receipt. Cleanup uses capped daily batches; an
            unusually large backlog can take longer. Local queues are bounded to 500 events and
            seven days. Turning sharing off clears unsent events, cancels active sends and removes
            the local analytics identifier. Re-enabling creates a fresh random identifier without
            linking it through an account. The first account-free upgrade also replaces the old
            analytics identifier and discards its unsent telemetry, preserving your choice and
            workspace history. Switching off cannot recall data already received. Usage counters are
            best-effort observations, separate from account and billing records. Custom model and
            command names are reduced to fixed categories rather than sent as free text.
          </p>
          <p className="mt-6">
            Remote desktop diagnostics keep known error categories, numeric source locations,
            process/release health and aggregate usage counters. They exclude error messages,
            function/file names, log excerpts and raw crash memory dumps. Diagnostic reports have
            separate retention. New diagnostics do not carry provider/model/execution/token data;
            historical rolling samples remain separately labelled until retention removes them.
            Extracted provider and turn usage rows are scheduled for deletion 90 days after receipt,
            with the same capped-batch limitation; other diagnostic event records currently have no
            automatic expiry. The 30-day product-event cleanup does not remove those records.
          </p>
          <p className="mt-6">
            Host execution aggregates follow that computer’s own product-sharing choice, including
            work requested by connected phones and controllers. Completed UTC-day snapshots use
            catalogued model and finite effort/mode/outcome categories. Token fields have separate
            measurement counts: absent values are unknown, while explicitly measured zero stays
            zero. Daily receipt hashes expire after 14 days; anonymous day/channel counters and
            coverage after 90 UTC days, using capped cleanup batches. No host/account identifier
            accompanies those model counters. Offline, late, capped and missing-time data can leave
            gaps; these are observations, separate from renderer events and billing totals.
          </p>
        </Section>

        <Section title="Retired Synara Beta diagnostics">
          <p>
            Synara Beta is retired and no longer receives updates. It sent crash, error,
            release-health and daily usage diagnostics automatically, using fixed categories,
            numeric source positions and bounded counters, without prompts, replies, file contents,
            credentials, error prose, function/file names, log excerpts or raw crash memory. After
            the updated diagnostics receiver is deployed, it acknowledges and discards further
            release diagnostics from installed Beta apps. Previously collected diagnostics follow
            the retention described above. Installed Beta apps also have a separate product
            analytics setting. To turn that sharing off, open Settings → Privacy and turn off
            <strong> Share product analytics</strong>. Stable does not send release diagnostics;
            only Synara Remote does, under its sharing switch. Older installed clients used broader
            diagnostics; legacy text is stripped at ingestion and raw dump routes are retired.
            Historical storage cleanup requires a separate operator action; this policy does not
            claim previously received data has already been deleted. See the{" "}
            <a
              href="https://github.com/Emanuele-web04/synara/blob/main/docs/diagnostics.md"
              className="text-[var(--accent-link)]"
            >
              diagnostics documentation
            </a>{" "}
            for its field allowlist and storage details.
          </p>
        </Section>

        <Section title="Feedback you choose to send">
          <p>
            The in-app <strong>Feedback Synara</strong> dialog sends your selected category and the
            details you enter when you send feedback. With diagnostics sharing enabled, Synara
            Remote bug reports attach up to 40 errors from this window in the 30 minutes before the
            first send attempt, when available. A retry of that report can reuse the same snapshot.
            The log contains predefined operation names, error categories, line and column numbers,
            and seconds since the window loaded. It excludes exception text, chat content, file
            paths and account identifiers.
          </p>
          <p>
            Feedback reports are delivered through our website and email provider to the Synara
            maintainer for support and product improvement, rather than being added to an analytics
            profile.
          </p>
        </Section>

        <Section title="Open source">
          <p>
            Synara is open source under the MIT license. If a sentence on this page isn&apos;t
            enough, you can verify every claim yourself —{" "}
            <a
              href="https://github.com/Emanuele-web04/synara"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent-link)] transition-colors hover:text-[var(--accent-link-hover)]"
            >
              read the code on GitHub
            </a>
            .
          </p>
        </Section>

        <Section title="About this website">
          <p>
            This marketing site (the page you&apos;re reading) uses privacy- friendly{" "}
            <a
              href="https://developers.cloudflare.com/web-analytics/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent-link)] transition-colors hover:text-[var(--accent-link-hover)]"
            >
              Cloudflare Web Analytics
            </a>{" "}
            for anonymous, aggregate visit counts. No cookies, no cross-site tracking, no selling of
            data.
          </p>
        </Section>

        <div className="mt-12 flex flex-col gap-4 border-t border-[var(--divide)] pt-8 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[12px] text-[var(--text-tertiary)]">
            Last updated {LAST_UPDATED}. Questions?{" "}
            <a
              href="https://x.com/emanueledpt"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[var(--accent-link)] transition-colors hover:text-[var(--accent-link-hover)]"
            >
              Reach out on X
            </a>
            .
          </p>
          <Link
            href="/install"
            className="inline-flex w-fit items-center gap-2 rounded-full bg-[var(--btn-primary-bg)] px-5 py-2.5 text-[13px] font-medium text-[var(--btn-primary-fg)] transition-opacity hover:opacity-90"
          >
            Download Synara
            <LuArrowDownToLine className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </main>

      <SiteFooter />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 border-t border-[var(--divide)] pt-8">
      <h2 className="text-[1.05rem] font-medium tracking-[-0.02em] text-[var(--text-primary)]">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-[14px] leading-[1.7] text-[var(--text-secondary)] [&_strong]:font-medium [&_strong]:text-[var(--text-primary)]">
        {children}
      </div>
    </section>
  );
}

function DataCard({
  tone,
  title,
  items,
}: {
  tone: "receive" | "never";
  title: string;
  items: string[];
}) {
  const isNever = tone === "never";
  return (
    <div className="rounded-2xl border border-[var(--divide)] bg-[var(--block-elevated)] p-5">
      <h3 className="text-[13px] font-medium text-[var(--text-primary)]">{title}</h3>
      <ul className="mt-3 space-y-2.5">
        {items.map((item) => (
          <li key={item} className="flex items-start gap-2.5 text-[13px] leading-snug">
            <span
              className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full ${
                isNever
                  ? "bg-[color-mix(in_oklab,var(--text-primary)_10%,transparent)] text-[var(--text-tertiary)]"
                  : "bg-[color-mix(in_oklab,var(--accent-link)_18%,transparent)] text-[var(--accent-link)]"
              }`}
            >
              {isNever ? (
                <LuX className="size-3" aria-hidden="true" />
              ) : (
                <LuCheck className="size-3" aria-hidden="true" />
              )}
            </span>
            <span className="text-[var(--text-secondary)]">{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
