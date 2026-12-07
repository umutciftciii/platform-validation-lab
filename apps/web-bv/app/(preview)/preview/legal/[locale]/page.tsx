import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { LEGAL_PREVIEW_LOCALES, legalPreview } from "@/lib/legal-preview";

import { LegalPreviewView } from "./view";

/** DP-496: the list of the language's texts under review (staging only, else 404). */
export default function LegalPreviewIndex({ params }: PageProps<"/preview/legal/[locale]">) {
  return (
    <Suspense fallback={null}>
      <Index params={params} />
    </Suspense>
  );
}

async function Index({ params }: { params: PageProps<"/preview/legal/[locale]">["params"] }) {
  await connection();
  const { locale } = await params;
  if (!LEGAL_PREVIEW_LOCALES.includes(locale)) notFound();
  const preview = await legalPreview();
  if (!preview) notFound();
  return <LegalPreviewView locale={locale} preview={preview} doc={null} />;
}
