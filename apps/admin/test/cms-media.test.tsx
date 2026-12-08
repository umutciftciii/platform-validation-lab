// DP-016 (ADR-036): the CMS media library in the admin — the upload proxy, the browser client's
// messages, the library screen (manage / read-only / refused) and the picker of the asset fields.
import { randomBytes } from "node:crypto";
import type { CmsMediaItem } from "@dream/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type ProxyConfig } from "../lib/api-proxy";
import { formatBytes, mediaErrorMessage, mediaFileSrc } from "../lib/cms-media-client";
import { createTranslator } from "../lib/i18n/translate";
import { proxyCmsMediaUpload } from "../lib/upload-proxy";
import { filterItems, MediaDetails, MediaGrid } from "../components/cms/media-library";
import {
  acceptFor,
  ChosenMediaPreview,
  fitsKinds,
  MediaLibraryProvider,
  MediaPickerButton,
} from "../components/cms/media-picker";
import { BV, COM, site } from "./support/content-fixtures";

const reads = new Map<string, unknown>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("../lib/server-api", () => ({
  serverRead: async (path: string, schema: { parse(v: unknown): unknown }) => {
    if (!reads.has(path)) return { ok: false, status: 404, code: "NOT_FOUND" };
    const v = reads.get(path);
    if (typeof v === "number") return { ok: false, status: v, code: "FORBIDDEN" };
    return { ok: true, data: schema.parse(v) };
  },
}));
vi.mock("../lib/server-session", () => ({ requireStaffSession: async () => ({}) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

const { default: MediaPage } = await import("../app/(console)/content/media/page");

const CMS = "/api/v1/admin/cms";
const EN = createTranslator("en");
/** A text as React writes it into HTML (apostrophes escaped). */
const asHtml = (text: string) => text.replaceAll("'", "&#x27;");
const IMG_ID = "0b6f0c52-3d1e-4f6a-9b7c-2a1d4e5f6a7b";
const GIF_ID = "1c7a1d63-4e2f-4a7b-8c8d-3b2e5f6a7b8c";

function item(over: Partial<CmsMediaItem> = {}): CmsMediaItem {
  return {
    id: IMG_ID,
    siteId: BV,
    site: "BV",
    kind: "IMAGE",
    mimeType: "image/jpeg",
    byteSize: 1_450_000,
    width: 3000,
    height: 1500,
    displayWidth: 2400,
    displayHeight: 1200,
    src: `/cms-media/bv/${IMG_ID}/2400x1200.webp`,
    sha256: "a".repeat(64),
    originalFilename: "terminal.jpg",
    title: "Tank terminal",
    altText: "Tank terminal at dusk",
    usageCount: 2,
    familyId: over.id ?? IMG_ID,
    fileVersion: 1,
    latestId: over.id ?? IMG_ID,
    latestVersion: 1,
    live: true,
    version: 1,
    createdAt: "2026-12-04T10:00:00.000Z",
    updatedAt: "2026-12-04T10:00:00.000Z",
    createdBy: { id: "0190f2a1-0000-7000-8000-0000000000e1", name: "Editor" },
    ...over,
  };
}
const ANIMATION = item({
  id: GIF_ID,
  kind: "ANIMATION",
  mimeType: "image/gif",
  width: 600,
  height: 400,
  displayWidth: 600,
  displayHeight: 400,
  src: `/cms-media/bv/${GIF_ID}/600x400.gif`,
  title: "Loop",
  usageCount: 0,
});

// --- upload proxy ----------------------------------------------------------------------------

const KEY = randomBytes(32).toString("base64url");
const CONFIG: ProxyConfig = { apiUrl: "http://api.internal:3000", proxyKey: KEY, trustedHops: 1 };

function upstream() {
  const seen: Array<{ url: string; init: RequestInit & { headers: Headers } }> = [];
  const fetchImpl = (async (url: string, init: RequestInit & { headers: Headers }) => {
    if (init.body instanceof ReadableStream) {
      const reader = init.body.getReader();
      while (!(await reader.read()).done);
    }
    seen.push({ url, init });
    return new Response(JSON.stringify({ item: {} }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { seen, deps: { fetch: fetchImpl, log: () => {} } };
}

function upload(type: string, bytes = 100) {
  return new Request(`https://admin.example/api/cms-media-upload/${BV}`, {
    method: "POST",
    headers: {
      "content-type": type,
      "content-length": String(bytes),
      origin: "https://admin.example",
      cookie: "__Host-dp_admin_session=abc",
      "x-dp-upload-filename": "loop.gif",
    },
    body: new Uint8Array(bytes),
    duplex: "half",
  } as RequestInit);
}

describe("CMS media upload proxy", () => {
  it("DP-456: forwards the replaced item's id of a new version, never a malformed one", async () => {
    const { seen, deps } = upstream();
    const withHeader = (value: string) => {
      const req = upload("image/jpeg");
      req.headers.set("x-dp-media-replaces", value);
      return req;
    };
    expect((await proxyCmsMediaUpload(withHeader(IMG_ID), BV, CONFIG, deps)).status).toBe(201);
    expect((await proxyCmsMediaUpload(withHeader("../x"), BV, CONFIG, deps)).status).toBe(201);
    expect(seen[0]!.init.headers.get("x-dp-media-replaces")).toBe(IMG_ID);
    expect(seen[1]!.init.headers.get("x-dp-media-replaces")).toBeNull();
  });

  it("streams an image or a GIF to the site's library route (PUT)", async () => {
    const { seen, deps } = upstream();
    for (const type of ["image/gif", "image/jpeg", "image/png", "image/webp"]) {
      expect((await proxyCmsMediaUpload(upload(type), BV, CONFIG, deps)).status).toBe(201);
    }
    expect(seen).toHaveLength(4);
    expect(seen[0]!.url).toBe(`${CONFIG.apiUrl}/api/v1/admin/cms/sites/${BV}/media`);
    expect(seen[0]!.init.method).toBe("PUT");
    expect(seen[0]!.init.headers.get("x-dp-proxy-key")).toBe(KEY);
    expect(seen[0]!.init.headers.get("x-dp-upload-filename")).toBe("loop.gif");
  });

  it("refuses other types, oversized bodies and bad site ids without calling the API", async () => {
    const { seen, deps } = upstream();
    expect((await proxyCmsMediaUpload(upload("image/svg+xml"), BV, CONFIG, deps)).status).toBe(415);
    expect((await proxyCmsMediaUpload(upload("video/mp4"), BV, CONFIG, deps)).status).toBe(415);
    const big = upload("image/png");
    big.headers.set("content-length", String(10 * 1024 * 1024 + 1));
    expect((await proxyCmsMediaUpload(big, BV, CONFIG, deps)).status).toBe(413);
    expect((await proxyCmsMediaUpload(upload("image/png"), "../../x", CONFIG, deps)).status).toBe(
      404,
    );
    expect(seen).toHaveLength(0);
  });
});

// --- client helpers ---------------------------------------------------------------------------

describe("client messages and helpers", () => {
  it("explains each refusal in the UI language", () => {
    const tr = createTranslator("tr");
    const rule = (r: string) => [{ path: "file", rule: r }];
    expect(mediaErrorMessage(409, "CONFLICT_STATE", rule("duplicate"), EN)).toBe(
      EN("content.media.errors.duplicate"),
    );
    expect(mediaErrorMessage(409, "CONFLICT_STATE", rule("in_use"), EN)).toBe(
      EN("content.media.errors.inUse"),
    );
    expect(mediaErrorMessage(400, "VALIDATION_FAILED", rule("too_small"), EN)).toBe(
      EN("content.media.errors.tooSmall"),
    );
    expect(mediaErrorMessage(413, null, [], EN)).toBe(EN("content.media.errors.tooLarge"));
    expect(mediaErrorMessage(415, null, [], EN)).toBe(EN("content.media.errors.type"));
    expect(mediaErrorMessage(403, "FORBIDDEN", [], tr)).toBe(tr("content.media.errors.forbidden"));
    expect(mediaErrorMessage(500, "INTERNAL_ERROR", [], EN)).toBe(
      EN("content.media.errors.generic"),
    );
    expect(tr("content.media.errors.inUse")).not.toBe(EN("content.media.errors.inUse"));
    expect(mediaErrorMessage(400, "VALIDATION_FAILED", rule("kind_mismatch"), EN)).toBe(
      EN("content.media.errors.kindMismatch"),
    );
  });

  it("formats sizes and names the admin file URLs", () => {
    expect(formatBytes(1_450_000, "en-GB")).toBe("1.4 MB");
    expect(formatBytes(820 * 1024, "en-GB")).toBe("820 KB");
    expect(formatBytes(10, "en-GB")).toBe("1 KB");
    expect(mediaFileSrc(IMG_ID, "thumb")).toBe(`${CMS}/media/${IMG_ID}/files/thumb`);
  });

  it("filters by kind and matches a field's kinds and upload types", () => {
    expect(filterItems([item(), ANIMATION], "all")).toHaveLength(2);
    expect(filterItems([item(), ANIMATION], "animation").map((i) => i.id)).toEqual([GIF_ID]);
    expect(filterItems([item(), ANIMATION], "image").map((i) => i.id)).toEqual([IMG_ID]);
    expect(fitsKinds(item(), ["image"])).toBe(true);
    expect(fitsKinds(ANIMATION, ["image"])).toBe(false);
    expect(fitsKinds(ANIMATION, ["image", "animation"])).toBe(true);
    expect(acceptFor(["image"])).toBe("image/jpeg,image/png,image/webp");
    expect(acceptFor(["animation"])).toBe("image/gif");
  });
});

// --- screens ----------------------------------------------------------------------------------

const render = async (query: Record<string, string> = {}) =>
  renderToStaticMarkup(await MediaPage({ searchParams: Promise.resolve(query) } as never));

const PAGE1 = "sort=newest&page=1&pageSize=25";

describe("the media library screen", () => {
  beforeEach(() => {
    reads.clear();
    reads.set(`${CMS}/context`, { sites: [site("BV"), site("CORPORATE")] });
    // UX-SCALE-3 (DP-506): the screen reads one page of the library.
    reads.set(`${CMS}/sites/${BV}/media?${PAGE1}`, {
      items: [item(), ANIMATION],
      canManage: true,
      pagination: { page: 1, pageSize: 25, total: 2, totalPages: 1 },
      counts: { all: 2, image: 1, animation: 1 },
    });
    reads.set(`${CMS}/sites/${COM}/media?${PAGE1}`, {
      items: [],
      canManage: false,
      pagination: { page: 1, pageSize: 25, total: 0, totalPages: 1 },
      counts: { all: 0, image: 0, animation: 0 },
    });
  });

  it("lists the site's files with upload for editors, under the Media tab", async () => {
    const html = await render();
    expect(html).toContain('href="/content/media?site=bv"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("Tank terminal");
    expect(html).toContain(`${CMS}/media/${IMG_ID}/files/thumb`);
    expect(html).toContain(asHtml(EN("content.media.upload.button")));
    expect(html).toContain(EN("content.media.count", { count: 2 }));
    expect(html).not.toContain(asHtml(EN("content.media.readOnly")));
  });

  it("keeps kind, search, sort and page in the address and asks the server for that page", async () => {
    reads.set(`${CMS}/sites/${BV}/media?sort=title&page=3&pageSize=50&kind=animation&q=tank`, {
      items: [ANIMATION],
      canManage: true,
      pagination: { page: 3, pageSize: 50, total: 101, totalPages: 3 },
      counts: { all: 140, image: 39, animation: 101 },
    });
    const html = await render({
      kind: "animation",
      q: "tank",
      sort: "title",
      page: "3",
      pageSize: "50",
    });
    expect(html).toContain(EN("content.media.count", { count: 101 }));
    expect(html).toContain("All (140)");
    expect(html).toContain("Images (39)");
    expect(html).toContain("Animations (101)");
    expect(html).toContain("101–101 of 101");
    // The filters go back to page 1 and keep search, sort and page size.
    expect(html).toContain(
      'href="/content/media?site=bv&amp;kind=image&amp;q=tank&amp;sort=title&amp;pageSize=50"',
    );
    expect(html).toContain(
      'href="/content/media?site=bv&amp;kind=animation&amp;q=tank&amp;sort=title&amp;page=2&amp;pageSize=50"',
    );
    expect(html).toContain('role="search"');
    expect(html).toContain('name="q" value="tank"');
  });

  it("says when nothing matches the search", async () => {
    reads.set(`${CMS}/sites/${BV}/media?sort=newest&page=1&pageSize=25&q=nothing`, {
      items: [],
      canManage: true,
      pagination: { page: 1, pageSize: 25, total: 0, totalPages: 1 },
      counts: { all: 0, image: 0, animation: 0 },
    });
    const html = await render({ q: "nothing" });
    expect(html).toContain(asHtml(EN("content.media.list.noMatch")));
  });

  it("is read-only without media:upload, and empty", async () => {
    const html = await render({ site: "corporate" });
    expect(html).toContain(asHtml(EN("content.media.readOnly")));
    expect(html).not.toContain(asHtml(EN("content.media.upload.button")));
    expect(html).toContain(asHtml(EN("content.media.empty.title")));
  });

  it("says when the library cannot be read, and when no site is readable", async () => {
    reads.set(`${CMS}/sites/${BV}/media?${PAGE1}`, 403);
    expect(await render()).toContain(asHtml(EN("content.media.picker.noAccess")));
    reads.set(`${CMS}/context`, { sites: [] });
    expect(await render()).toContain(asHtml(EN("content.pages.shared.noAccessTitle")));
  });
});

describe("the library picker of asset fields", () => {
  it("is offered only inside a page editor's site and never read-only", () => {
    const button = (disabled = false) => (
      <MediaPickerButton kinds={["image"]} value="" disabled={disabled} onChoose={() => {}} />
    );
    expect(renderToStaticMarkup(button())).toBe("");
    const inSite = (node: React.ReactNode) =>
      renderToStaticMarkup(
        <MediaLibraryProvider site={{ siteId: BV, siteName: "BV" }}>{node}</MediaLibraryProvider>,
      );
    expect(inSite(button())).toContain(asHtml(EN("content.media.picker.open")));
    expect(inSite(button(true))).toBe("");
  });

  it("previews a chosen library file by its admin thumbnail, nothing for static files", () => {
    expect(renderToStaticMarkup(<ChosenMediaPreview src={item().src} />)).toContain(
      `${CMS}/media/${IMG_ID}/files/thumb`,
    );
    expect(renderToStaticMarkup(<ChosenMediaPreview src="/media/x.webp" />)).toBe("");
  });

  it("marks the file in use in the grid", () => {
    const html = renderToStaticMarkup(
      <MediaGrid items={[item(), ANIMATION]} selected={ANIMATION.src} onOpen={() => {}} />,
    );
    expect(html.match(/aria-pressed="true"/g) ?? []).toHaveLength(1);
  });
});

// DP-456 / DP-452: the details list every file version with its own usage and public state.
describe("the details of an item with versions", () => {
  const V2 = "2d8b2e74-5f3a-4b8c-9d9e-4c3f6a7b8c9d";
  const usage = (states: ("DRAFT" | "LIVE" | "HISTORY")[]) => ({
    pageId: "0190f2a1-0000-7000-8000-0000000000a1",
    title: "Storage",
    locale: "en",
    path: "/storage",
    kind: "TEMPLATE" as const,
    templateKey: "standard",
    states,
  });
  const version = (
    id: string,
    n: number,
    live: boolean,
    states: ("DRAFT" | "LIVE" | "HISTORY")[],
  ) => ({
    id,
    fileVersion: n,
    src: `/cms-media/bv/${id}/2400x1200.webp`,
    mimeType: "image/jpeg" as const,
    byteSize: 1000,
    displayWidth: 2400,
    displayHeight: 1200,
    originalFilename: `v${n}.jpg`,
    createdAt: "2026-12-04T10:00:00.000Z",
    createdBy: { id: "0190f2a1-0000-7000-8000-0000000000e1", name: "Editor" },
    live,
    usage: states.length ? [usage(states)] : [],
  });
  const details = (canManage: boolean) =>
    renderToStaticMarkup(
      <MediaDetails
        detail={{
          item: item({ latestId: V2, latestVersion: 2, live: true }),
          usage: [usage(["DRAFT", "LIVE"])],
          versions: [version(V2, 2, false, []), version(IMG_ID, 1, true, ["DRAFT", "LIVE"])],
          canManage,
        }}
        onClose={() => {}}
        onChanged={() => {}}
        onDeleted={() => {}}
        onVersionUploaded={() => {}}
        onOpenVersion={() => {}}
      />,
    );

  it("lists both versions, says this one is older and is served, offers a new version", () => {
    const html = details(true);
    expect(html).toContain('data-testid="media-versions"');
    expect(html).toContain(EN("content.media.detail.versionLabel", { version: 2 }));
    expect(html).toContain(EN("content.media.detail.versionLabel", { version: 1 }));
    expect(html).toContain(EN("content.media.detail.versionNewest"));
    expect(html).toContain('data-testid="media-older-version"');
    expect(html).toContain(asHtml(EN("content.media.detail.publicYes")));
    expect(html).toContain(EN("content.media.detail.versionUsageNone"));
    expect(html).toContain(asHtml(EN("content.media.detail.newVersion")));
    expect(html).toContain('data-testid="media-version-input"');
  });

  it("offers no new version without media:upload", () => {
    const html = details(false);
    expect(html).toContain('data-testid="media-versions"');
    expect(html).not.toContain('data-testid="media-version-input"');
  });
});
