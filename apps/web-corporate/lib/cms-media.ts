/**
 * DP-016 (ADR-036): files of the CMS media library at `/cms-media/<site>/<id>/<w>x<h>.<ext>`,
 * streamed from the platform API with this site's key. Only this site's own items answer (the
 * API derives the site from the key; another site's address is a 404 here before any request).
 * Pure (no `@/` imports) so `node --test` runs it as is.
 */
import { cmsMediaRef } from "@dream/contracts";

export interface MediaApi {
  apiUrl: string;
  proxyKey: string;
}

const TIMEOUT_MS = 5_000;

export async function cmsMediaResponse(
  site: "BV" | "CORPORATE",
  params: { site: string; id: string; file: string },
  config: MediaApi | null,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const notFound = (status = 404) =>
    new Response("Not found", { status, headers: { "Cache-Control": "no-store" } });
  const ref = cmsMediaRef(`/cms-media/${params.site}/${params.id}/${params.file}`);
  if (!ref || ref.site !== site || !config) return notFound();
  let res: Response;
  try {
    res = await fetchImpl(`${config.apiUrl}/api/v1/public/cms/media/${ref.id}/${params.file}`, {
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
    headers: {
      "Content-Type": type,
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
