/**
 * DP-452 (ADR-036 D8): whether `src` is a CMS media library file, at its public address
 * (`/cms-media/…`) or inside a signed preview (`/preview/<token>/cms-media/…`). Such files are
 * rendered without the Next image optimiser: its cache keys on the URL alone and would keep a
 * file for hours after its page was taken back. Dependency-free (client components use it).
 */
export function isLibraryMediaSrc(src: string | null | undefined): boolean {
  return (
    typeof src === "string" && /^\/(?:preview\/[^/]+\/)?cms-media\/(?:bv|corporate)\//.test(src)
  );
}
