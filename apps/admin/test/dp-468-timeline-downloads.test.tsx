// DP-467 / DP-468 (ADR-039 D4/D5): the CRM contact history shows every delivered PDF — a visitor's
// (after the request form) and a member's — with product, document, type, time, channel and
// reference, and the database's automatic link of a member's lead to a person. Rendered on the
// server in English and Turkish; the API decides what is listed.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CRM_TIMELINE_TYPES, type CrmTimelineItem } from "@dream/contracts";
import { TimelineEntry, readTimelineType, timelineHref } from "../components/crm/timeline";
import { createTranslator } from "../lib/i18n/translate";

const AT = "2026-12-06T09:30:00.000Z";
const PERSON = { id: "0190f3a0-0000-7000-8000-00000000d001", displayName: "Ann Jansen" };
const LEAD = { id: "0190f3a0-0000-7000-8000-00000000d002", label: "ann@acme.example" };
const DOC = {
  title: "Technical data sheet",
  type: "TDS",
  product: { code: "DP-4T-10W40", name: "Dream Moto 4T 10W-40" },
};

const entry = (over: Partial<CrmTimelineItem> & Pick<CrmTimelineItem, "source" | "id" | "type">) =>
  ({
    key: `${over.source}:${over.id}`,
    at: AT,
    siteKey: "BV",
    company: null,
    person: PERSON,
    lead: LEAD,
    actor: null,
    channel: null,
    subject: null,
    body: null,
    email: null,
    phone: null,
    document: null,
    event: null,
    fromStatus: null,
    toStatus: null,
    fromStaff: null,
    toStaff: null,
    fromCompany: null,
    toCompany: null,
    fromPerson: null,
    toPerson: null,
    ...over,
  }) satisfies CrmTimelineItem;

const memberDownload = entry({
  source: "download",
  id: "0190f3a0-0000-7000-8000-00000000d003",
  type: "DOCUMENT_DOWNLOAD",
  document: DOC,
  download: { channel: "MEMBER", reference: "M-7K2Q9XH4", revisionNumber: 3 },
});
const visitorDownload = entry({
  source: "download",
  id: "0190f3a0-0000-7000-8000-00000000d004",
  type: "DOCUMENT_DOWNLOAD",
  document: DOC,
  download: { channel: "VISITOR", reference: "AB12CD34", revisionNumber: 2 },
});
const autoLink = entry({
  source: "crm",
  id: "0190f3a0-0000-7000-8000-00000000d005",
  type: "RELATION_CHANGE",
  event: "LEAD_PERSON_AUTO",
  toPerson: PERSON,
});

const render = (e: CrmTimelineItem, locale: "en" | "tr") =>
  renderToStaticMarkup(
    <ul>
      <TimelineEntry
        e={e}
        t={createTranslator(locale)}
        date={
          new Intl.DateTimeFormat(locale, {
            dateStyle: "medium",
            timeStyle: "short",
            timeZone: "UTC",
          })
        }
        showPerson
      />
    </ul>,
  );

describe("DP-468 PDF downloads in the contact history", () => {
  it("is a type of its own with a filter of its own", () => {
    expect(CRM_TIMELINE_TYPES).toContain("DOCUMENT_DOWNLOAD");
    expect(readTimelineType("document_download")).toBe("DOCUMENT_DOWNLOAD");
    expect(timelineHref("/crm/people/x", "DOCUMENT_DOWNLOAD")).toBe(
      "/crm/people/x?tab=contacts&type=DOCUMENT_DOWNLOAD",
    );
  });

  it("shows a member download: document, product, channel, member reference, revision, time", () => {
    const html = render(memberDownload, "en");
    expect(html).toContain("PDF download");
    expect(html).toContain("Downloaded: Technical data sheet");
    expect(html).toContain("Product: DP-4T-10W40 · Dream Moto 4T 10W-40");
    expect(html).toContain("Member download · member M-7K2Q9XH4 · Revision 3");
    expect(html).toContain("downloaded by the member");
    expect(html).toContain(`dateTime="${AT}"`);
    expect(html).toContain('data-download="MEMBER"');
    expect(html).not.toContain("sent by the visitor");
  });

  it("shows a visitor download with the request reference", () => {
    const html = render(visitorDownload, "en");
    expect(html).toContain("Visitor download · request AB12CD34 · Revision 2");
    expect(html).toContain("downloaded by the visitor");
    expect(html).toContain('data-download="VISITOR"');
  });

  it("names the automatic link of a member's lead (no staff member did it)", () => {
    const html = render(autoLink, "en");
    expect(html).toContain(
      "Lead ann@acme.example linked to Ann Jansen automatically (verified member e-mail)",
    );
    expect(html).toContain("automatically");
    expect(html).not.toContain("sent by the visitor");
  });

  it("speaks Turkish with the same entries", () => {
    expect(render(memberDownload, "tr")).toContain("Üye indirmesi · üye M-7K2Q9XH4 · Revizyon 3");
    expect(render(memberDownload, "tr")).toContain("İndirilen: Technical data sheet");
    expect(render(visitorDownload, "tr")).toContain("Ziyaretçi indirmesi · talep AB12CD34");
    expect(render(autoLink, "tr")).toContain("otomatik bağlandı");
  });
});
