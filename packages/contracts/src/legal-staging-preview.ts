/**
 * DP-496: the STAGING preview of the legal texts under review — what the company's lawyer and the
 * owner read on staging before anything is approved. It publishes nothing and changes no row:
 *
 * - The API answers `GET /api/v1/public/legal-texts/staging-preview` (proxy key, the site's own
 *   texts only) only when `DP_LEGAL_STAGING_PREVIEW=on` and `DP_DEPLOY_ENV` is not production; the
 *   API refuses to start with the switch on in production. The sites show it under
 *   `/preview/legal/<locale>/<document>` with the same two conditions, never indexed or cached.
 * - Per document and language the site's own DRAFT is shown, else the current published version
 *   (the site's own or the shared one). Shared drafts and other sites' texts are never shown.
 * - Visitors never see `[[LEGAL-REVIEW: …]]` points: they are removed here and stay in the admin
 *   (the stored text is not touched). Their count is shown in the TEST notice.
 * - Hosting country: staging assumes Türkiye (`STAGING_HOSTING_ASSUMPTION`), a TEMPORARY staging
 *   value only. The paragraph of the drafts' hosting choice is reduced to the option that fits it
 *   (BV, an EU company: "server outside the EU" with Türkiye; Corporate: "server in Türkiye").
 *   This decides nothing for production: the production hosting country is open, and the transfer
 *   rules (BV → Türkiye SCC, Corporate → B.V. KVKK Art. 9) stay in the text and in the checklist.
 * - Forms, consent evidence and the real `/privacy` and `/cookies` pages never read the preview.
 */
import { z } from "zod";
import {
  LEGAL_REVIEW_MARKER,
  PrivacySectionsSchema,
  openReviewMarkers,
  policyFromMarkup,
} from "./admin/legal-texts.js";

export const LEGAL_STAGING_PREVIEW_API = "/api/v1/public/legal-texts/staging-preview";
/** The site's route below its own origin (no language prefix: a technical address). */
export const LEGAL_STAGING_PREVIEW_PATH = "/preview/legal";

/** The documents the preview shows, in this order. */
export const LEGAL_STAGING_PREVIEW_DOCUMENTS = [
  "PRIVACY_POLICY",
  "COOKIE_POLICY",
  "CONTACT_NOTICE",
  "MARKETING_CONSENT",
] as const;
export type LegalStagingPreviewDocument = (typeof LEGAL_STAGING_PREVIEW_DOCUMENTS)[number];

/** The address segment of each document. */
export const LEGAL_STAGING_PREVIEW_SLUGS: Readonly<Record<LegalStagingPreviewDocument, string>> = {
  PRIVACY_POLICY: "privacy",
  COOKIE_POLICY: "cookies",
  CONTACT_NOTICE: "contact-notice",
  MARKETING_CONSENT: "marketing-consent",
};

/** The languages each site's preview offers (its source documents' languages). */
export const LEGAL_STAGING_PREVIEW_LOCALES = {
  BV: ["en", "nl"],
  CORPORATE: ["tr", "en"],
} as const satisfies Record<"BV" | "CORPORATE", readonly string[]>;

/** Staging's temporary hosting assumption (DP-496; never a production decision). */
export const STAGING_HOSTING_ASSUMPTION = {
  country: "TR",
  names: { en: "Türkiye", nl: "Turkije", tr: "Türkiye" } as Readonly<Record<string, string>>,
} as const;

/** `DP_LEGAL_STAGING_PREVIEW`: "on" switches the preview on; anything else (or unset) is off. */
export function legalStagingPreviewSwitch(raw: string | undefined): boolean {
  return (raw ?? "").trim().toLowerCase() === "on";
}

/** Whether the preview may answer here: switched on, and never in production (or an unknown env). */
export function legalStagingPreviewEnabled(env: {
  deployEnv: string | undefined;
  switch: string | undefined;
}): boolean {
  const deploy = (env.deployEnv ?? "local").trim() || "local";
  if (deploy !== "local" && deploy !== "staging") return false;
  return legalStagingPreviewSwitch(env.switch);
}

const OPTION = /^(Option|Optie|Seçenek) ([AB]) – [^:\n]*:\s*/;
const COUNTRY = /\[(COUNTRY|LAND|ÜLKE)\]/g;
/** A line left with only its label once its marker is gone ("Last updated:"). */
const EMPTY_LABEL = /^[^:\n[\]]{1,40}:\s*$/;

export interface StagingPreviewText {
  text: string;
  /** Open `[[LEGAL-REVIEW]]` points of the stored text (removed from `text`). */
  openPoints: number;
  /** Whether the hosting choice was reduced to the staging assumption. */
  hostingAssumed: boolean;
}

/**
 * The stored text as staging shows it: the hosting option of the staging assumption kept (its
 * label removed, the country filled in), the other option removed, every review marker removed,
 * and lines left empty by that (a publication date still to be entered) dropped. A text whose
 * hosting paragraphs are not found is shown with only its markers removed.
 */
export function stagingPreviewText(
  site: "BV" | "CORPORATE",
  locale: string,
  stored: string,
): StagingPreviewText {
  const openPoints = openReviewMarkers(stored).length;
  const strip = (t: string) => t.replace(LEGAL_REVIEW_MARKER, "").replace(/^[ \t]+/, "");
  const blocks = stored.replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const keep: "A" | "B" = site === "BV" ? "B" : "A";
  const options = blocks.map((b) => OPTION.exec(strip(b))?.[2] ?? null);
  const hostingAssumed = options.includes("A") && options.includes("B");
  const country =
    STAGING_HOSTING_ASSUMPTION.names[locale] ?? (STAGING_HOSTING_ASSUMPTION.names["en"] as string);
  const out: string[] = [];
  blocks.forEach((block, i) => {
    const option = options[i];
    let b = strip(block);
    if (hostingAssumed && option) {
      if (option !== keep) return;
      b = b.replace(OPTION, "").replace(COUNTRY, country);
    }
    const lines = b
      .split("\n")
      .map((l) =>
        strip(l)
          .replace(/[ \t]{2,}/g, " ")
          .trimEnd(),
      )
      .filter((l) => !EMPTY_LABEL.test(l.trim()));
    const joined = lines.join("\n").trim();
    if (joined) out.push(joined);
  });
  return { text: out.join("\n\n"), openPoints, hostingAssumed };
}

// --- the API's answer ------------------------------------------------------------------------------

const PreviewDocumentSchema = z.strictObject({
  key: z.enum(LEGAL_STAGING_PREVIEW_DOCUMENTS),
  locale: z.string(),
  /** A site draft under review, or the current published version. */
  source: z.enum(["draft", "published"]),
  /** The published version's name; null for a draft. */
  version: z.string().nullable(),
  legalReview: z.enum(["REQUIRED", "APPROVED"]),
  /** SHA-256 of the stored text (what the admin's review record names). */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  openPoints: z.number().int().min(0),
  hostingAssumed: z.boolean(),
  /** The privacy policy as sections; every other document as plain text. */
  sections: PrivacySectionsSchema.nullable(),
  text: z.string().nullable(),
  updatedAt: z.string(),
});
export type LegalStagingPreviewDocumentView = z.infer<typeof PreviewDocumentSchema>;

export const LegalStagingPreviewResponseSchema = z.strictObject({
  site: z.enum(["BV", "CORPORATE"]),
  hostingAssumption: z.literal("TR"),
  documents: z.array(PreviewDocumentSchema),
});
export type LegalStagingPreviewResponse = z.infer<typeof LegalStagingPreviewResponseSchema>;

/** One stored row as the API reads it for the preview. */
export interface LegalStagingPreviewRow {
  siteId: string | null;
  key: string;
  locale: string;
  status: "DRAFT" | "PUBLISHED";
  version: string | null;
  legalReview: "REQUIRED" | "APPROVED";
  text: string;
  sha256: string;
  publishedAt: Date | null;
  updatedAt: Date;
}

/**
 * The preview of one site from its rows and the shared ones (pure): per document and language
 * of the site's preview, its own draft, else the newest published version (its own before the
 * shared one). Documents without either are left out.
 */
export function legalStagingPreviewFrom(
  site: "BV" | "CORPORATE",
  siteId: string,
  rows: readonly LegalStagingPreviewRow[],
): LegalStagingPreviewResponse {
  const documents: LegalStagingPreviewDocumentView[] = [];
  for (const locale of LEGAL_STAGING_PREVIEW_LOCALES[site]) {
    for (const key of LEGAL_STAGING_PREVIEW_DOCUMENTS) {
      const mine = rows.filter((r) => r.key === key && r.locale === locale);
      const draft = mine.find((r) => r.status === "DRAFT" && r.siteId === siteId);
      const newest = (scope: string | null) =>
        mine
          .filter((r) => r.status === "PUBLISHED" && r.siteId === scope)
          .sort((a, b) => (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0))[0];
      const row = draft ?? newest(siteId) ?? newest(null);
      if (!row) continue;
      const view = stagingPreviewText(site, locale, row.text);
      let sections: LegalStagingPreviewDocumentView["sections"] = null;
      let text: string | null = view.text;
      if (key === "PRIVACY_POLICY") {
        const parsed = policyFromMarkup(view.text);
        if (!parsed.ok) continue; // a policy that does not parse is not shown (fail closed)
        sections = parsed.sections;
        text = null;
      }
      documents.push({
        key,
        locale,
        source: row.status === "DRAFT" ? "draft" : "published",
        version: row.status === "PUBLISHED" ? row.version : null,
        legalReview: row.legalReview,
        sha256: row.sha256,
        openPoints: view.openPoints,
        hostingAssumed: view.hostingAssumed,
        sections,
        text,
        updatedAt: row.updatedAt.toISOString(),
      });
    }
  }
  return { site, hostingAssumption: "TR", documents };
}

// --- what the sites show ---------------------------------------------------------------------------

export interface LegalStagingPreviewLabels {
  /** The TEST notice's heading (the owner's wording, in the page's language). */
  notice: string;
  noticeText: string;
  hosting: string;
  openPoints: string;
  draft: string;
  published: string;
  documents: Readonly<Record<LegalStagingPreviewDocument, string>>;
  index: string;
}

export const LEGAL_STAGING_PREVIEW_LABELS: Readonly<Record<string, LegalStagingPreviewLabels>> = {
  tr: {
    notice: "TEST — Hukuki inceleme devam ediyor",
    noticeText:
      "Bu sayfa yalnız staging ortamındadır. Metin henüz hukuken onaylanmamıştır ve yayımlanmış bir metin değildir; formlarda kullanılmaz.",
    hosting:
      "Sunucu ülkesi: Türkiye — yalnız staging için geçici varsayım. Production barındırma ülkesi henüz belirlenmedi.",
    openPoints: "Admin'de açık hukuki inceleme noktası: {n}",
    draft: "İnceleme taslağı",
    published: "Yayınlı sürüm {version} (hukuki onay: {review})",
    documents: {
      PRIVACY_POLICY: "Gizlilik Politikası ve KVKK Aydınlatma Metni",
      COOKIE_POLICY: "Çerez Politikası",
      CONTACT_NOTICE: "İletişim formu aydınlatma metni",
      MARKETING_CONSENT: "Ticari elektronik ileti izni",
    },
    index: "Hukuki metinler (staging önizlemesi)",
  },
  en: {
    notice: "TEST — Legal review in progress",
    noticeText:
      "This page exists on staging only. The text is not legally approved and is not a published text; the forms do not use it.",
    hosting:
      "Server country: Türkiye — a temporary assumption for staging only. The production hosting country has not been decided.",
    openPoints: "Open legal-review points in the admin: {n}",
    draft: "Review draft",
    published: "Published version {version} (legal review: {review})",
    documents: {
      PRIVACY_POLICY: "Privacy Policy",
      COOKIE_POLICY: "Cookie Policy",
      CONTACT_NOTICE: "Contact form notice",
      MARKETING_CONSENT: "Marketing consent",
    },
    index: "Legal texts (staging preview)",
  },
  nl: {
    notice: "TEST — Juridische beoordeling loopt",
    noticeText:
      "Deze pagina bestaat alleen op staging. De tekst is juridisch niet goedgekeurd en is geen gepubliceerde tekst; de formulieren gebruiken hem niet.",
    hosting:
      "Land van de server: Turkije — een tijdelijke aanname alleen voor staging. Het land van de productiehosting is nog niet bepaald.",
    openPoints: "Open punten voor juridische beoordeling in de admin: {n}",
    draft: "Concept ter beoordeling",
    published: "Gepubliceerde versie {version} (juridische beoordeling: {review})",
    documents: {
      PRIVACY_POLICY: "Privacyverklaring",
      COOKIE_POLICY: "Cookieverklaring",
      CONTACT_NOTICE: "Tekst bij het contactformulier",
      MARKETING_CONSENT: "Toestemming voor marketing",
    },
    index: "Juridische teksten (staging-voorbeeld)",
  },
};

export function legalStagingPreviewLabels(locale: string): LegalStagingPreviewLabels {
  return (LEGAL_STAGING_PREVIEW_LABELS[locale] ??
    LEGAL_STAGING_PREVIEW_LABELS["en"]) as LegalStagingPreviewLabels;
}

/** The document an address segment names, or null. */
export function legalStagingPreviewDocumentOf(slug: string): LegalStagingPreviewDocument | null {
  for (const key of LEGAL_STAGING_PREVIEW_DOCUMENTS) {
    if (LEGAL_STAGING_PREVIEW_SLUGS[key] === slug) return key;
  }
  return null;
}

/** Fills `{name}` in a preview label. */
export function interpolateLegalPreview(
  label: string,
  values: Readonly<Record<string, string>>,
): string {
  return label.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m);
}

// --- LEGAL-PREVIEW-FINAL: real 404s and one main heading ------------------------------------------

/** An address of the preview as the site's proxy reads it before the page renders. */
export type LegalStagingPreviewRoute =
  | { kind: "index"; locale: string }
  | { kind: "document"; locale: string; key: LegalStagingPreviewDocument }
  | { kind: "not-found" };

/**
 * The preview address `pathname` names for `site` (pure; null when it is not a preview address,
 * or ends in a slash: the proxy's trailing-slash 308 answers that one first). The pages stream
 * (cacheComponents + Suspense), so a `notFound()` inside them is a "soft 404" (HTTP 200 with the
 * not-found view): the proxy answers the 404 before rendering instead. A language this site's
 * preview does not have (BV `tr`, Corporate `nl`), an unknown document or a deeper path is
 * `not-found` without any read; whether the preview answers at all and has the document in that
 * language is the proxy's one API read (`legalStagingPreviewHas`).
 */
export function legalStagingPreviewRoute(
  pathname: string,
  site: "BV" | "CORPORATE",
): LegalStagingPreviewRoute | null {
  const base = LEGAL_STAGING_PREVIEW_PATH;
  if (pathname !== base && !pathname.startsWith(`${base}/`)) return null;
  if (pathname.endsWith("/")) return null;
  const parts = pathname.slice(base.length + 1).split("/");
  const [locale, slug, ...rest] = parts;
  const locales: readonly string[] = LEGAL_STAGING_PREVIEW_LOCALES[site];
  if (!locale || !locales.includes(locale) || rest.length > 0) return { kind: "not-found" };
  if (slug === undefined) return { kind: "index", locale };
  const key = legalStagingPreviewDocumentOf(slug);
  return key ? { kind: "document", locale, key } : { kind: "not-found" };
}

/**
 * Whether the preview's answer has a page for `route` (pure): the index while the language has at
 * least one document, a document while it has that document in that language. A preview that did
 * not answer (switched off, production, a failed read) has none: every address is a 404.
 */
export function legalStagingPreviewHas(
  preview: LegalStagingPreviewResponse | null,
  route: LegalStagingPreviewRoute,
): boolean {
  if (!preview || route.kind === "not-found") return false;
  if (route.kind === "index") return preview.documents.some((d) => d.locale === route.locale);
  return preview.documents.some((d) => d.key === route.key && d.locale === route.locale);
}

const fold = (s: string) =>
  s
    .normalize("NFKC")
    .toLocaleLowerCase("tr")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Whether the policy's first section only repeats the page's main heading (pure). The drafts open
 * with a `## Privacy Policy` section (`## Gizlilik Politikası` under Corporate's "Gizlilik
 * Politikası ve KVKK Aydınlatma Metni"), so the page showed the title twice. Such a section keeps
 * its id and every paragraph and list item; only its heading is left out (the page's H1 says it).
 * The stored text is not touched.
 */
export function legalPreviewRepeatsTitle(
  title: string,
  sections: readonly { title: string }[] | null,
): boolean {
  const first = sections?.[0];
  if (!first) return false;
  const page = fold(title);
  const head = fold(first.title);
  return head.length > 0 && (page === head || page.startsWith(`${head} `));
}
