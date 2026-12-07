import {
  LEGAL_STAGING_PREVIEW_PATH,
  LEGAL_STAGING_PREVIEW_SLUGS,
  interpolateLegalPreview,
  legalPreviewRepeatsTitle,
  legalStagingPreviewLabels,
  type LegalStagingPreviewDocumentView,
  type LegalStagingPreviewResponse,
} from "@dream/contracts";

/** DP-496: the TEST notice, the document switcher and one document (Corporate's look). */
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
    <main className="container-site section">
      <div className="prose-width">
        <div role="note" data-testid="legal-preview-notice" className="notice">
          <p>
            <strong>{ui.notice}</strong>
          </p>
          <p>{ui.noticeText}</p>
          <p>{ui.hosting}</p>
          {doc ? (
            <p>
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
        <nav aria-label={ui.index} className="legal-preview-nav">
          {docs.map((d) => (
            <a
              key={d.key}
              href={`${LEGAL_STAGING_PREVIEW_PATH}/${locale}/${LEGAL_STAGING_PREVIEW_SLUGS[d.key]}`}
              aria-current={doc?.key === d.key ? "page" : undefined}
              className="legal-preview-link"
            >
              {ui.documents[d.key]}
            </a>
          ))}
        </nav>
        {doc ? (
          <article className="legal-preview-article">
            <h1>{ui.documents[doc.key]}</h1>
            {doc.sections
              ? doc.sections.map((s, n) => (
                  <section key={s.id} id={s.id}>
                    {n === 0 && skipFirstHeading ? null : <h2>{s.title}</h2>}
                    {s.paragraphs.map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                    {s.list ? (
                      <ul>
                        {s.list.map((item, i) => (
                          <li key={i}>{item}</li>
                        ))}
                      </ul>
                    ) : null}
                  </section>
                ))
              : (doc.text ?? "").split(/\n{2,}/).map((p, i) => (
                  <p key={i} className="legal-preview-pre">
                    {p}
                  </p>
                ))}
          </article>
        ) : (
          <h1 className="legal-preview-article">{ui.index}</h1>
        )}
      </div>
    </main>
  );
}
