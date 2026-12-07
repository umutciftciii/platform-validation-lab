import {
  LEGAL_STAGING_PREVIEW_PATH,
  LEGAL_STAGING_PREVIEW_SLUGS,
  interpolateLegalPreview,
  legalPreviewRepeatsTitle,
  legalStagingPreviewLabels,
  type LegalStagingPreviewDocumentView,
  type LegalStagingPreviewResponse,
} from "@dream/contracts";

/** DP-496: the TEST notice, the document switcher and one document (BV's look). */
export function LegalPreviewView({
  locale,
  preview,
  doc,
}: {
  locale: string;
  preview: LegalStagingPreviewResponse;
  doc: LegalStagingPreviewDocumentView | null;
}) {
  const ui = legalStagingPreviewLabels(locale);
  const docs = preview.documents.filter((d) => d.locale === locale);
  // LEGAL-PREVIEW-FINAL: one main heading. The policy's opening section repeats the title (its
  // paragraphs stay; only that heading is left out, the H1 says it).
  const skipFirstHeading = doc
    ? legalPreviewRepeatsTitle(ui.documents[doc.key], doc.sections)
    : false;
  return (
    <main className="mx-auto max-w-3xl px-5 pb-20 pt-8 lg:pt-12">
      <div
        role="note"
        data-testid="legal-preview-notice"
        className="rounded-2xl border border-amber/60 bg-amber/[0.12] px-5 py-4 text-sm text-glass"
      >
        <p className="text-base font-semibold tracking-wide">{ui.notice}</p>
        <p className="mt-1 text-steel">{ui.noticeText}</p>
        <p className="mt-1 text-steel">{ui.hosting}</p>
        {doc ? (
          <p className="mt-1 text-steel">
            {doc.source === "draft"
              ? ui.draft
              : interpolateLegalPreview(ui.published, {
                  version: doc.version ?? "",
                  review: doc.legalReview,
                })}
            {" · "}
            {interpolateLegalPreview(ui.openPoints, { n: String(doc.openPoints) })}
          </p>
        ) : null}
      </div>
      <nav aria-label={ui.index} className="mt-6 flex flex-wrap gap-2 text-sm">
        {docs.map((d) => (
          <a
            key={d.key}
            href={`${LEGAL_STAGING_PREVIEW_PATH}/${locale}/${LEGAL_STAGING_PREVIEW_SLUGS[d.key]}`}
            aria-current={doc?.key === d.key ? "page" : undefined}
            className={`rounded-full border px-3 py-1 ${
              doc?.key === d.key ? "border-amber text-glass" : "border-glass/20 text-steel"
            }`}
          >
            {ui.documents[d.key]}
          </a>
        ))}
      </nav>
      {doc ? (
        <article className="mt-8">
          <h1 className="text-[clamp(1.6rem,4vw,2.4rem)] font-medium leading-tight [font-stretch:115%]">
            {ui.documents[doc.key]}
          </h1>
          {doc.sections
            ? doc.sections.map((s, n) => (
                <section key={s.id} id={s.id} className="mt-8">
                  {n === 0 && skipFirstHeading ? null : (
                    <h2 className="text-xl font-medium text-glass">{s.title}</h2>
                  )}
                  {s.paragraphs.map((p, i) => (
                    <p key={i} className="mt-3 leading-relaxed text-glass/90">
                      {p}
                    </p>
                  ))}
                  {s.list ? (
                    <ul className="mt-3 list-disc space-y-1 pl-5 leading-relaxed text-glass/90">
                      {s.list.map((item, i) => (
                        <li key={i}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ))
            : (doc.text ?? "")
                .split(/\n{2,}/)
                .map((p, i) => (
                  <p key={i} className="mt-4 whitespace-pre-line leading-relaxed text-glass/90">
                    {p}
                  </p>
                ))}
        </article>
      ) : (
        <h1 className="mt-8 text-2xl font-medium">{ui.index}</h1>
      )}
    </main>
  );
}
