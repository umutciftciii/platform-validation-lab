import { legalStagingPreviewDocumentOf } from "@dream/contracts";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { LEGAL_PREVIEW_LOCALES, legalPreview } from "@/lib/legal-preview";

import { LegalPreviewView } from "../view";

type Params = PageProps<"/preview/legal/[locale]/[doc]">["params"];

/**
 * DP-496: one legal text under review as staging shows it (TEST notice, no review markers, the
 * temporary hosting assumption). A 404 where the preview is off, in production, or for a document
 * or language this site's preview does not have. Read per request (inside Suspense).
 * LEGAL-PREVIEW-FINAL: the HTTP 404 itself comes from proxy.ts (`legalPreviewAnswer`) before
 * rendering; the `notFound()` here only guards a request the proxy did not see.
 */
export default function LegalPreviewDocument({ params }: { params: Params }) {
  return (
    <Suspense fallback={null}>
      <Document params={params} />
    </Suspense>
  );
}

async function Document({ params }: { params: Params }) {
  await connection();
  const { locale, doc: slug } = await params;
  const key = legalStagingPreviewDocumentOf(slug);
  if (!key || !LEGAL_PREVIEW_LOCALES.includes(locale)) notFound();
  const preview = await legalPreview();
  const doc = preview?.documents.find((d) => d.key === key && d.locale === locale);
  if (!preview || !doc) notFound();
  return <LegalPreviewView locale={locale} preview={preview} doc={doc} />;
}
