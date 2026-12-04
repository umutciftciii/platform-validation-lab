// DP-016 (ADR-036): same-origin upload of one CMS media library item of a site. Streams one raw
// image or GIF (≤ 10 MB) to the API; the contract and its limits live in lib/upload-proxy.ts.
import { errorBody } from "@dream/contracts";
import { randomUUID } from "node:crypto";
import { loadProxyConfig, type ProxyConfig } from "../../../../lib/api-proxy";
import { proxyCmsMediaUpload } from "../../../../lib/upload-proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

let config: ProxyConfig | undefined;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ siteId: string }> },
): Promise<Response> {
  try {
    config ??= loadProxyConfig(process.env);
  } catch (error) {
    console.error(`upload proxy: ${(error as Error).message}`);
    return Response.json(errorBody("BAD_GATEWAY", randomUUID()), {
      status: 502,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const { siteId } = await params;
  return proxyCmsMediaUpload(request, siteId, config, {
    fetch: globalThis.fetch,
    log: (line) => console.error(line),
  });
}
