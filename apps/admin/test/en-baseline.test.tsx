// ML-11 (DP-242) EN regression: the English console renders exactly as before the dictionary.
// test/fixtures/en-baseline/*.html were recorded by running THIS file on private main 5d6f184
// (before ML-11) with ML11_RECORD_EN set; the current code must render the same HTML in English.
// Only two kinds of difference are removed before comparing: the new language switch (ML-11's one
// visible addition) and React's `<!-- -->` separators between adjacent text nodes (a sentence that
// was "text {value}" is one string now). This file imports nothing ML-11 added, so it runs on both.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers({ "x-dp-pathname": "/staff" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/staff",
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("../lib/server-session", () => ({
  getStaffSession: async () => null,
  requireStaffSession: async () => ({
    user: { email: "editor@fixture.invalid", displayName: "Fixture Editor" },
    isSystemOwner: true,
  }),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async () => ({ ok: true, data: { reviewOnly: false } }),
}));

const { default: LoginPage } = await import("../app/login/page");
const { default: EnrolPage } = await import("../app/enrol/page");
const { default: ResetPage } = await import("../app/reset/page");
const { default: NotFound } = await import("../app/not-found");
const { default: Loading } = await import("../app/(console)/loading");
const { default: ConsoleError } = await import("../app/(console)/error");
const sectionModule = await import("../app/(console)/[section]/page");
const { default: ConsoleLayout } = await import("../app/(console)/layout");
const { AppShell } = await import("../components/shell/app-shell");
const { Sidebar } = await import("../components/shell/sidebar");

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "en-baseline");
const RECORD = process.env["ML11_RECORD_EN"] === "1";

/** ML-13b (DP-244): the one navigation entry added since the recording (Translations). */
const TRANSLATIONS_NAV = /<li><a [^>]*href="\/translations">[\s\S]*?<\/a><\/li>/g;
/** DP-298 (ADR-031): the Legal texts entry (shown here because the mocked reads all succeed). */
const LEGAL_TEXTS_NAV = /<li><a [^>]*href="\/legal-texts">[\s\S]*?<\/a><\/li>/g;
/** CRM-1 (ADR-032): the CRM entry (companies) added since the recording. */
const CRM_NAV = /<li><a [^>]*href="\/crm">[\s\S]*?<\/a><\/li>/g;
/** DP-039 (ADR-037): the Members entry (customer memberships) added since the recording. */
const MEMBERS_NAV = /<li><a [^>]*href="\/members">[\s\S]*?<\/a><\/li>/g;
/** A1 (DP-117): Settings is ready now (no "Soon" mark); the entry is compared without it. */
const SETTINGS_NAV = /<li><a [^>]*href="\/settings">[\s\S]*?<\/a><\/li>/g;
/**
 * ADM-1 (DP-316, DP-070): Sites and the audit log are ready now (no "Soon" mark); the entries are
 * compared without them, as Settings.
 */
const SITES_NAV = /<li><a [^>]*href="\/sites">[\s\S]*?<\/a><\/li>/g;
const AUDIT_NAV = /<li><a [^>]*href="\/audit">[\s\S]*?<\/a><\/li>/g;
/**
 * EMAIL-SETUP E1 / DP-391 / CRM-EMAIL-UX (ADR-032 D20, D24, D26): E-mail settings (owner only),
 * CRM → E-mail → Settings — formerly E-mail integrations and E-mail sending.
 */
const EMAIL_SETTINGS_NAV = /<li><a [^>]*href="\/crm\/email\/configuration">[\s\S]*?<\/a><\/li>/g;
/**
 * DP-404 (ADR-034): the notification bell in the top bar (before the account menu) and the
 * account menu's link to the notification settings.
 */
const NOTIFICATION_BELL =
  /<div class="relative" data-notification-bell="">[\s\S]*?(?=<div class="relative"><button)/g;
const NOTIFICATION_SETTINGS_ITEM =
  /<a (?=[^>]*href="\/notifications\/settings")[^>]*>[\s\S]*?<\/a>/g;

/**
 * Removes the ML-11 language switch (and its phone-only row), the DP-273 theme-switch tabindex,
 * the ML-13b Translations and DP-298 Legal texts navigation entries and text-node separators,
 * and UI-1's design tokens (folded back to the free sizes they replaced).
 */
export function normalize(html: string): string {
  return (
    html
      .replace(TRANSLATIONS_NAV, "")
      .replace(LEGAL_TEXTS_NAV, "")
      .replace(CRM_NAV, "")
      .replace(MEMBERS_NAV, "")
      .replace(SETTINGS_NAV, "")
      .replace(SITES_NAV, "")
      .replace(AUDIT_NAV, "")
      .replace(EMAIL_SETTINGS_NAV, "")
      .replace(NOTIFICATION_BELL, "")
      .replace(NOTIFICATION_SETTINGS_ITEM, "")
      // DP-404: React's useId values follow the tree position; the bell before the account menu
      // moves them (the ids themselves are not text the user sees).
      .replace(/_R_[0-9a-zA-Z]+_/g, "_R_")
      .replace(
        /<div class="mt-3 flex items-center justify-between text-xs text-ink-3 sm:hidden"><span>Language<\/span><div role="radiogroup" aria-label="Language"[\s\S]*?<\/div><\/div>/g,
        "",
      )
      .replace(/<div role="radiogroup" aria-label="Language"[\s\S]*?<\/div>/g, "")
      // DP-273: the theme switch's options carry a roving tabindex (one Tab stop); nothing else.
      .replace(
        /(<button type="button" role="radio" aria-checked="(?:true|false)" aria-label="[^"]*" title="[^"]*") tabindex="(?:0|-1)"/g,
        "$1",
      )
      .replaceAll("<!-- -->", "")
      // UI-1 (DP-483, F-01 to F-04): the design system's tokens replace free sizes; classes only,
      // folded back to the values they stand for (globals.css).
      .replace(/class="[^"]*"/g, (attr) =>
        attr
          .replace(
            "type-display-title mt-4 text-white",
            "type-display mt-4 text-[2.75rem] font-semibold text-white",
          )
          .replace(
            /type-display-title (mt-2 )?text-ink/,
            "type-display $1text-[2rem] font-semibold text-ink",
          )
          .replace(/(?<=[" ])text-body(?=[" ])/g, "text-[0.9375rem]")
          .replace(/(?<=[" ])h-control(?=[" ])/g, "h-10")
          .replace(/(?<=[" ])w-rail(?=[" ])/g, "w-[264px]")
          .replace(/(?<=[" ])lg:pl-rail(?=[" ])/g, "lg:pl-[264px]"),
      )
  );
}

const section = (slug: string) => ({ params: Promise.resolve({ section: slug }) }) as never;

const SCREENS: Record<string, () => Promise<ReactElement>> = {
  login: async () => (await LoginPage()) as ReactElement,
  enrol: async () => <EnrolPage />,
  reset: async () => <ResetPage />,
  "not-found": async () => (await NotFound()) as ReactElement,
  loading: async () => (await Loading()) as ReactElement,
  error: async () => (
    <ConsoleError error={Object.assign(new Error("x"), { digest: "123456" })} reset={() => {}} />
  ),
  "console-layout": async () => (await ConsoleLayout({ children: <p>page</p> })) as ReactElement,
  "shell-review-only": async () => (
    <AppShell user={{ name: "Reviewer", email: "r@x.test" }} environmentLabel="Staging" reviewOnly>
      <p>page</p>
    </AppShell>
  ),
  "sidebar-compact": async () => <Sidebar compact environmentLabel="Production" />,
};

describe("EN rendering is identical to before ML-11", () => {
  if (RECORD) mkdirSync(DIR, { recursive: true });

  it.each(Object.keys(SCREENS))("%s", async (name) => {
    const html = renderToStaticMarkup(await SCREENS[name]!());
    const file = path.join(DIR, `${name}.html`);
    if (RECORD) {
      writeFileSync(file, `${html}\n`);
      return;
    }
    expect(normalize(html)).toBe(normalize(readFileSync(file, "utf8").replace(/\n$/, "")));
  });

  // ADM-1: the audit log was the last placeholder module (recording section-audit.html); it has
  // its own screen now, so the placeholder page answers 404 for it.
  it("section-audit (ADM-1: no placeholder any more)", async () => {
    await expect(sectionModule.default(section("audit"))).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(sectionModule.default(section("sites"))).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("page titles", async () => {
    const titles = {
      section: (await sectionModule.generateMetadata(section("audit"))).title,
      unknown: (await sectionModule.generateMetadata(section("nope"))).title,
    };
    const file = path.join(DIR, "titles.json");
    if (RECORD) {
      writeFileSync(file, `${JSON.stringify(titles, null, 2)}\n`);
      return;
    }
    expect(titles).toEqual(JSON.parse(readFileSync(file, "utf8")));
  });
});
