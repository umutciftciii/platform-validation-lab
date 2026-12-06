// A1.2 admin package. New texts only — no existing English text changes: DP-216 the redirects the
// next publication switches off (address summary), DP-215 the references to redirected addresses
// (editors and the SEO overview).
const A12_ADDED: ReadonlySet<string> = new Set([
  "catalog.common.address.retiring",
  "catalog.common.address.retiringLabel",
  "catalog.common.address.origin.MANUAL",
  "catalog.common.address.origin.IMPORT",
  "catalog.common.redirected.label",
  "catalog.common.redirected.intro",
  "catalog.common.redirected.canonical",
  "catalog.common.redirected.link",
  "catalog.common.redirected.useTarget",
  "seo.overview.redirected.title",
  "seo.overview.redirected.description",
  "seo.overview.redirected.canonical",
  "seo.overview.redirected.link",
  "seo.overview.redirected.field",
  "seo.overview.redirected.redirectsTo",
  "seo.overview.redirected.open",
]);
export const a12Added = (k: string): boolean => A12_ADDED.has(k);
