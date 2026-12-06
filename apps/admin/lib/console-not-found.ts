import { findSection } from "./navigation";

/**
 * DP-296: which console addresses are a 404 before anything is streamed.
 *
 * The console layout is force-dynamic and `(console)/loading.tsx` wraps every page in a Suspense
 * boundary, so a page that calls `notFound()` does so after the response has started: the browser
 * gets the "Page not found" screen (noindex) with HTTP 200. The layout runs before that boundary,
 * so it decides here, with what it already has (the path from proxy.ts and the session the API
 * returned), and throws `notFound()` itself: the response is a real 404 with the same not-found
 * screen. Presentation only, like the navigation: the API still answers 404/403 on every call.
 *
 *  - an unknown first segment (no console route and no placeholder module of the navigation);
 *  - the system owner's pages for anyone else (`/owner/confirm` stays: the person the operator
 *    named confirms there before being the owner);
 *  - the AI centre while the platform AI switch is off (DP-287);
 *  - the e-mail pages that are a 404 while e-mail tracking is off (CRM-6).
 *
 * Deeper unknown addresses (`/seo/nope`) match no route at all and were already a 404. A record
 * page with an id that does not exist still answers 200 (the page learns it from the API after the
 * response has started); see the backlog.
 */

/** The first path segments of the console's own routes (app/(console)/<segment>). */
export const CONSOLE_SEGMENTS: ReadonlySet<string> = new Set([
  "ai",
  "audit",
  "company-review",
  "content",
  "crm",
  "customer-data-access",
  "leads",
  "legal-texts",
  "members",
  "notifications",
  "owner",
  "products",
  "seo",
  "settings",
  "sites",
  "staff",
  "translations",
]);

const OWNER_OPEN = new Set(["/owner/confirm"]);
const EMAIL_TRACKING_PAGES = [
  "/crm/email/compose",
  "/crm/email/settings",
  "/crm/email/messages",
  // CRM-EMAIL-UX (ADR-032 D26): the Accounts tab (formerly /crm/email/settings).
  "/crm/email/accounts",
];
/** CRM-EMAIL-UX: the platform's e-mail set-up — the system owner's, also with the module off. */
const EMAIL_OWNER_PAGES = ["/crm/email/configuration"];

export interface ConsoleViewer {
  isSystemOwner: boolean;
  features?: { aiCenter?: boolean; emailTracking?: boolean } | undefined;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function consoleNotFound(pathname: string, viewer: ConsoleViewer): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (path === "/" || path === "") return false;
  const first = path.split("/")[1] ?? "";
  if (!CONSOLE_SEGMENTS.has(first)) {
    // `[section]`: a module of the navigation that is not built yet shows its placeholder.
    const item = findSection(first);
    return !(item && !item.ready && path === `/${first}`);
  }
  if (under(path, "/owner") && !OWNER_OPEN.has(path)) return !viewer.isSystemOwner;
  if (under(path, "/ai")) return viewer.features?.aiCenter !== true;
  if (EMAIL_OWNER_PAGES.some((p) => under(path, p))) return !viewer.isSystemOwner;
  if (EMAIL_TRACKING_PAGES.some((p) => under(path, p))) {
    return viewer.features?.emailTracking !== true;
  }
  return false;
}
