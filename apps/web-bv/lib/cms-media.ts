/**
 * DP-016 (ADR-036): files of the CMS media library at `/cms-media/<site>/<id>/<w>x<h>.<ext>`,
 * streamed from the platform API with this site's key. Only this site's own items answer (the
 * API derives the site from the key; another site's address is a 404 here before any request).
 *
 * DP-452 (ADR-036 D8): the API answers the public address only while live content uses the item
 * (a minute in shared caches); a signed preview reads drafts' files at
 * `/preview/<token>/cms-media/…` with its token (never cached, never indexed).
 * Pure (no `@/` imports) so `node --test` runs it as is.
 */
import { cmsMediaRef } from "@dream/contracts";

export interface MediaApi {
  apiUrl: string;
  proxyKey: string;
}

const TIMEOUT_MS = 5_000;

/** A signed preview token of this site (the API verifies it; this only bounds the shape). */
const TOKEN = /^v1\.[0-9a-f-]{36}\.(BV|CORPORATE)\.\d{10,13}\.[0-9a-f]{64}$/;

export async function cmsMediaResponse(
  site: "BV" | "CORPORATE",
  params: { site: string; id: string; file: string },
  config: MediaApi | null,
  fetchImpl: typeof fetch = fetch,
  previewToken?: string,
): Promise<Response> {
  const preview = previewToken !== undefined;
  const notFound = (status = 404) =>
    new Response("Not found", { status, headers: { "Cache-Control": "no-store" } });
  const ref = cmsMediaRef(`/cms-media/${params.site}/${params.id}/${params.file}`);
  if (!ref || ref.site !== site || !config) return notFound();
  if (preview && TOKEN.exec(previewToken)?.[1] !== site) return notFound();
  const path = preview
    ? `preview/${previewToken}/${ref.id}/${params.file}`
    : `${ref.id}/${params.file}`;
  let res: Response;
  try {
    res = await fetchImpl(`${config.apiUrl}/api/v1/public/cms/media/${path}`, {
      headers: { "X-DP-Proxy-Key": config.proxyKey, Accept: "image/*" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    console.error("cms media: request failed (network)");
    return notFound(502);
  }
  const type = ref.kind === "animation" ? "image/gif" : "image/webp";
  if (res.status !== 200 || res.headers.get("content-type") !== type) {
    await res.arrayBuffer().catch(() => undefined);
    return notFound(res.status !== 404 && res.status !== 200 ? 502 : 404);
  }
  return new Response(res.body, {
    status: 200,
    headers: preview
      ? {
          "Content-Type": type,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Robots-Tag": "noindex, nofollow, noarchive",
          "Referrer-Policy": "no-referrer",
        }
      : {
          "Content-Type": type,
          // DP-452: the file stops being public when its page is taken back.
          "Cache-Control": "public, max-age=60, must-revalidate",
          "X-Content-Type-Options": "nosniff",
        },
  });
}
