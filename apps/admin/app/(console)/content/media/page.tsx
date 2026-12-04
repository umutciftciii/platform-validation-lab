import type { Metadata } from "next";
import { CmsContextResponseSchema, CmsMediaListResponseSchema } from "@dream/contracts";
import { ContentTabs } from "../../../../components/cms/content-tabs";
import { MediaLibrary } from "../../../../components/cms/media-library";
import { pickCmsSite } from "../../../../components/cms/parts";
import { PageHeader, SiteSwitcher } from "../../../../components/catalog/parts";
import { EmptyState, ErrorState } from "../../../../components/ui";
import { getTranslator } from "../../../../lib/i18n/server";
import { serverRead } from "../../../../lib/server-api";
import { requireStaffSession } from "../../../../lib/server-session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return { title: t("content.media.meta.title") };
}

const CMS = "/api/v1/admin/cms";

/**
 * DP-016 (ADR-036): the media library of one site. Listing needs `media:read` on the site;
 * uploading, editing and deleting `media:upload` (the API decides and says so in `canManage`).
 */
export default async function MediaLibraryPage({ searchParams }: PageProps<"/content/media">) {
  await requireStaffSession();
  const params = await searchParams;
  const t = await getTranslator();
  const context = await serverRead(`${CMS}/context`, CmsContextResponseSchema);
  if (!context.ok || context.data.sites.length === 0) {
    return (
      <div className="space-y-8">
        <PageHeader icon="content" title={t("content.media.title")} />
        <div className="rounded-2xl border border-dashed border-line-strong bg-surface">
          <EmptyState icon="shield" title={t("content.pages.shared.noAccessTitle")}>
            {t("content.pages.shared.noAccessBody")}
          </EmptyState>
        </div>
      </div>
    );
  }
  const { sites } = context.data;
  const site = pickCmsSite(sites, typeof params["site"] === "string" ? params["site"] : undefined);
  const sp = site.key.toLowerCase();
  const list = await serverRead(`${CMS}/sites/${site.id}/media`, CmsMediaListResponseSchema);

  return (
    <div className="space-y-6 sm:space-y-8">
      <PageHeader
        icon="content"
        title={t("content.media.title")}
        description={t("content.media.intro")}
      />

      <ContentTabs current="media" siteParam={sp} t={t} />

      <SiteSwitcher
        sites={sites}
        current={site.id}
        hrefFor={(s) => `/content/media?site=${s.key.toLowerCase()}`}
      />

      {list.ok ? (
        // Remounted per site: the list, filter and dialogs belong to one site.
        <MediaLibrary key={site.id} siteId={site.id} initial={list.data} />
      ) : (
        <ErrorState title={t("content.media.picker.failed")}>
          {list.status === 403
            ? t("content.media.picker.noAccess")
            : t("content.pages.shared.tryAgain")}
        </ErrorState>
      )}
    </div>
  );
}
