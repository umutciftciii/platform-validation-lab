// DP-499: the publication card names the publisher; the system owner reads "System" (DP-111,
// ADR-018 D6, kept) and the card now says what that word means, in English and Turkish.
import { CmsPageSchema, SYSTEM_ACTOR_ID } from "@dream/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NoticeProvider } from "../components/catalog/notices";
import { PublicationPanel } from "../components/cms/publication-panel";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";
import { detail, homePage, publication } from "./support/content-fixtures";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
}));

const page = (publishedBy: { id: string; name: string }) =>
  CmsPageSchema.parse(
    detail({ ...homePage, publication: publication({ path: "/", publishedBy }) }, {}),
  );

const render = (locale: AdminLocale, publishedBy: { id: string; name: string }) =>
  renderToStaticMarkup(
    <LocaleProvider locale={locale}>
      <NoticeProvider>
        <PublicationPanel
          page={page(publishedBy)}
          version={4}
          dirty={false}
          canPublish
          previewable
        />
      </NoticeProvider>
    </LocaleProvider>,
  );

describe("publication card publisher (DP-499)", () => {
  for (const locale of ["en", "tr"] as const) {
    const t = createTranslator(locale);
    const hint = t("content.editor.publication.systemPublisher");

    it(`${locale}: a named staff member is shown by name, without the System hint`, () => {
      const html = render(locale, {
        id: "0198f000-0000-7000-8000-0000000000a1",
        name: "Ada Editor",
      });
      expect(html).toContain("Ada Editor");
      expect(html).not.toContain('data-testid="system-publisher-hint"');
    });

    it(`${locale}: the system owner reads System, and the card explains it`, () => {
      const html = render(locale, { id: SYSTEM_ACTOR_ID, name: "System" });
      expect(html).toContain("System");
      expect(html).toContain('data-testid="system-publisher-hint"');
      expect(hint).toMatch(locale === "en" ? /system owner account/ : /sistem sahibi hesabı/);
      expect(html).toContain(hint);
    });
  }
});
