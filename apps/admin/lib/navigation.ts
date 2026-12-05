import { ADMIN_SCREENS, type AdminScreenId } from "@dream/contracts";
import { en } from "./i18n/messages/en";

/**
 * Console navigation model. Ready modules have their own routes (overview, products since PM-1, content since CMS S1);
 * the others are not built yet and render an empty state that says so. Showing an item here grants nothing: every action is
 * authorised by the API (RBAC, F1-001/F1-002), not by the presence of a link.
 *
 * ML-11: labels and summaries are dictionary messages (`nav.items.<id>`, `nav.groups.<id>`); the
 * `label`/`summary` fields keep the English text for code that is not language-aware.
 */
export type IconName =
  | "overview"
  | "content"
  | "products"
  | "search"
  | "inbox"
  | "sites"
  | "staff"
  | "shield"
  | "audit"
  | "settings"
  | "translate"
  | "ai"
  | "building"
  | "key";

export type NavItemId = keyof typeof en.nav.items;
export type NavGroupId = keyof typeof en.nav.groups;

export interface NavItem {
  id: NavItemId;
  slug: string;
  href: string;
  label: string;
  icon: IconName;
  /** One line for the module's empty state. */
  summary: string;
  ready: boolean;
  /** DP-110: shown only to the system owner (the API answers 404 to anyone else anyway). */
  ownerOnly?: boolean;
  /**
   * DP-287: shown only while the session's feature is on (`features.aiCenter`: AI switched on by
   * the system owner and readable by the user). The API answers 404 anyway while AI is off.
   */
  feature?: Exclude<keyof NavFeatures, "screens">;
}

/** DP-287: the session's feature flags the navigation depends on (StaffSessionResponse). */
export interface NavFeatures {
  aiCenter?: boolean;
  /**
   * DP-298 (ADR-031): the user may read the legal texts (holds legal_text:edit or
   * legal_text:publish). Presentation only: the API answers 403 on every legal-text route anyway.
   */
  legalTexts?: boolean;
  /**
   * RBAC-1a (DP-433): the screens of ADMIN_SCREENS the user may open (from the session). A listed
   * screen missing here is hidden; undefined (older API) hides nothing. Presentation only.
   */
  screens?: readonly AdminScreenId[];
}

/** RBAC-1a: a screen of ADMIN_SCREENS is shown only when the session names it. */
function screenAllowed(id: NavItemId, screens: readonly AdminScreenId[] | undefined): boolean {
  if (!screens || !Object.hasOwn(ADMIN_SCREENS, id)) return true;
  return screens.includes(id as AdminScreenId);
}

export interface NavGroup {
  id: NavGroupId;
  label: string;
  items: readonly NavItem[];
}

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "workspace",
    label: en.nav.groups.workspace,
    items: [
      {
        id: "overview",
        slug: "",
        href: "/",
        label: en.nav.items.overview.label,
        icon: "overview",
        summary: en.nav.items.overview.summary,
        ready: true,
      },
      {
        id: "content",
        slug: "content",
        href: "/content",
        label: en.nav.items.content.label,
        icon: "content",
        summary: en.nav.items.content.summary,
        ready: true,
      },
      {
        // DP-298 (ADR-031): versioned legal and consent texts; shown only with legal_text:edit
        // or legal_text:publish (`features.legalTexts`, decided by the console layout).
        id: "legalTexts",
        slug: "legal-texts",
        href: "/legal-texts",
        label: en.nav.items.legalTexts.label,
        icon: "shield",
        summary: en.nav.items.legalTexts.summary,
        ready: true,
        feature: "legalTexts",
      },
      {
        id: "products",
        slug: "products",
        href: "/products",
        label: en.nav.items.products.label,
        icon: "products",
        summary: en.nav.items.products.summary,
        ready: true,
      },
      {
        // ML-13b (DP-244): translation packages — export, dry run, import as drafts.
        id: "translations",
        slug: "translations",
        href: "/translations",
        label: en.nav.items.translations.label,
        icon: "translate",
        summary: en.nav.items.translations.summary,
        ready: true,
      },
      {
        // DP-209: site SEO defaults and the SEO state of every page, article and product.
        id: "seo",
        slug: "seo",
        href: "/seo",
        label: en.nav.items.seo.label,
        icon: "search",
        summary: en.nav.items.seo.summary,
        ready: true,
      },
      {
        // DP-172 (ADR-022): proposed product texts for the company's approval.
        id: "companyReview",
        slug: "company-review",
        href: "/company-review",
        label: en.nav.items.companyReview.label,
        icon: "inbox",
        summary: en.nav.items.companyReview.summary,
        ready: true,
      },
      {
        id: "leads",
        slug: "leads",
        href: "/leads",
        label: en.nav.items.leads.label,
        icon: "inbox",
        summary: en.nav.items.leads.summary,
        ready: true,
      },
      {
        // DP-039 (ADR-037): customer memberships of the public sites (membership:read).
        id: "members",
        slug: "members",
        href: "/members",
        label: en.nav.items.members.label,
        icon: "key",
        summary: en.nav.items.members.summary,
        ready: true,
      },
      {
        // CRM-1 (ADR-032): CRM 360° — companies and their account owners (crm:read).
        id: "crm",
        slug: "crm",
        href: "/crm",
        label: en.nav.items.crm.label,
        icon: "building",
        summary: en.nav.items.crm.summary,
        ready: true,
      },
      {
        id: "sites",
        slug: "sites",
        href: "/sites",
        label: en.nav.items.sites.label,
        icon: "sites",
        summary: en.nav.items.sites.summary,
        // ADM-1 / DP-316: read-only Sites screen (site:read).
        ready: true,
      },
    ],
  },
  {
    id: "administration",
    label: en.nav.groups.administration,
    items: [
      {
        id: "staff",
        slug: "staff",
        href: "/staff",
        label: en.nav.items.staff.label,
        icon: "staff",
        summary: en.nav.items.staff.summary,
        ready: true,
      },
      {
        // DP-287 (ADR-030): hidden unless AI is on and the user may read the AI Center.
        id: "ai",
        slug: "ai",
        href: "/ai",
        label: en.nav.items.ai.label,
        icon: "ai",
        summary: en.nav.items.ai.summary,
        ready: true,
        feature: "aiCenter",
      },
      {
        id: "audit",
        slug: "audit",
        href: "/audit",
        label: en.nav.items.audit.label,
        icon: "audit",
        summary: en.nav.items.audit.summary,
        // ADM-1 / DP-070 (A2): the audit log (audit:read).
        ready: true,
      },
      {
        id: "settings",
        slug: "settings",
        href: "/settings",
        label: en.nav.items.settings.label,
        icon: "settings",
        summary: en.nav.items.settings.summary,
        // A1 (DP-117, ADR-033): Settings → Account (the user menu's "Account settings" too).
        ready: true,
      },
    ],
  },
  {
    // DP-110 (ADR-018): the system owner's system administration.
    id: "owner",
    label: en.nav.groups.owner,
    items: [
      {
        id: "owner",
        slug: "owner",
        href: "/owner",
        label: en.nav.items.owner.label,
        icon: "shield",
        summary: en.nav.items.owner.summary,
        ready: true,
        ownerOnly: true,
      },
      {
        // EMAIL-SETUP E1 (ADR-032 D20): the platform's OAuth applications of the e-mail
        // integration (System administration → E-mail integrations).
        id: "emailIntegrations",
        slug: "owner/email-integrations",
        href: "/owner/email-integrations",
        label: en.nav.items.emailIntegrations.label,
        icon: "inbox",
        summary: en.nav.items.emailIntegrations.summary,
        ready: true,
        ownerOnly: true,
      },
      {
        // DP-391 (ADR-032 D24): the platform's send policy (System administration → E-mail
        // sending): TEST / LIVE and the allowed recipients.
        id: "emailSending",
        slug: "owner/email-sending",
        href: "/owner/email-sending",
        label: en.nav.items.emailSending.label,
        icon: "inbox",
        summary: en.nav.items.emailSending.summary,
        ready: true,
        ownerOnly: true,
      },
    ],
  },
];

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

/**
 * The navigation a viewer sees: owner-only items (and empty groups) are left out for staff. A
 * review-only user (DP-172: the company reviewer) sees the company review only. DP-287: an item of
 * a feature (the AI Center; DP-298: the legal texts) only while the session's feature is on.
 * RBAC-1a: a screen of ADMIN_SCREENS only when the session says the user holds one of its
 * permissions.
 */
export function navGroupsFor(
  isOwner: boolean,
  reviewOnly = false,
  features: NavFeatures = {},
): readonly NavGroup[] {
  if (reviewOnly) {
    return NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((i) => i.slug === "company-review"),
    })).filter((g) => g.items.length > 0);
  }
  return NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter(
      (i) =>
        (isOwner || !i.ownerOnly) &&
        (!i.feature || features[i.feature] === true) &&
        screenAllowed(i.id, features.screens),
    ),
  })).filter((g) => g.items.length > 0);
}

export function findSection(slug: string): NavItem | undefined {
  // DP-287: a feature's item has its own route; the placeholder section never names it.
  return NAV_ITEMS.find((item) => item.slug === slug && item.slug !== "" && !item.feature);
}

/**
 * DP-416: console pages that are not items of the navigation (reached from the top bar), with the
 * message key that names them in the breadcrumb. The most specific path comes first.
 */
type ShellPageLabel = "notifications.settings.title" | "notifications.page.title";
export type BreadcrumbLabel = `nav.items.${NavItemId}.label` | ShellPageLabel;

const SHELL_PAGES: readonly { href: string; label: ShellPageLabel }[] = [
  { href: "/notifications/settings", label: "notifications.settings.title" },
  { href: "/notifications", label: "notifications.page.title" },
];

/**
 * DP-416: the message key that names the current page in the breadcrumb: the navigation item, a
 * top-bar page, or null (the breadcrumb then shows only the console's name, never twice).
 */
export function breadcrumbLabel(pathname: string): BreadcrumbLabel | null {
  const item = NAV_ITEMS.find((i) => isActive(i, pathname));
  if (item) return `nav.items.${item.id}.label`;
  const page = SHELL_PAGES.find((p) => pathname === p.href || pathname.startsWith(`${p.href}/`));
  return page ? page.label : null;
}

export function isActive(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/";
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
