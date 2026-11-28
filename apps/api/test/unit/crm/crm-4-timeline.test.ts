/**
 * CRM-4 (ADR-032 D12): the contracts of the unified contact history — the entry input (notes,
 * calls, meetings, e-mails logged by hand), the type filter and the page cursor — and the
 * notification e-mail of a document request. The reads and writes themselves (access, merging,
 * paging, audit, row-level security, the database guard) are covered by the integration tests
 * (leads.int.test.ts, "CRM-4 unified contact history").
 */
import { describe, expect, it } from "vitest";
import {
  CRM_TIMELINE_PAGE_SIZE,
  CRM_TIMELINE_TYPES,
  CrmTimelineEntryInputSchema,
  CrmTimelineResponseSchema,
} from "@dream/contracts";
import { decodeCursor, encodeCursor, parseTypes } from "../../../src/crm/crm-timeline.service.js";
import { notificationMail } from "../../../src/leads/lead-notification-sender.service.js";

const ID = "0190a8b4-0000-7000-8000-000000000001";
const AT = "2026-11-28T10:00:00.000Z";
const parse = (v: unknown) => CrmTimelineEntryInputSchema.safeParse(v);

describe("CRM-4 timeline entry input", () => {
  it("takes a note, a call, a meeting and an e-mail, trimmed", () => {
    expect(parse({ type: "NOTE", body: "  Wants samples. \r\n" }).data).toEqual({
      type: "NOTE",
      body: "Wants samples.",
      personId: null,
    });
    expect(parse({ type: "CALL", occurredAt: AT, subject: " Delivery ", body: "" }).data).toEqual({
      type: "CALL",
      occurredAt: AT,
      subject: "Delivery",
      body: null,
      personId: null,
    });
    expect(parse({ type: "MEETING", occurredAt: AT, body: "Visited the plant." }).success).toBe(
      true,
    );
    const mail = parse({
      type: "EMAIL",
      direction: "OUTBOUND",
      occurredAt: AT,
      subject: "Quote",
      from: "Sanne <sales@dream.example>",
      to: "ann@acme.example, bob@acme.example",
      body: "Dear Ann,\n\nplease find the quote.",
      personId: ID.toUpperCase(),
    });
    expect(mail.success).toBe(true);
    expect(mail.data).toMatchObject({ personId: ID, body: "Dear Ann,\n\nplease find the quote." });
  });

  it("refuses what the database would refuse", () => {
    const future = new Date(Date.now() + 60 * 60_000).toISOString();
    for (const bad of [
      { type: "NOTE", body: "   " },
      { type: "NOTE", body: "x".repeat(4001) },
      { type: "CALL", occurredAt: AT },
      { type: "CALL", occurredAt: AT, subject: "", body: "" },
      { type: "CALL", occurredAt: future, subject: "Later" },
      { type: "CALL", occurredAt: "1999-12-31T23:00:00.000Z", subject: "Old" },
      { type: "MEETING", occurredAt: "yesterday", subject: "x" },
      { type: "EMAIL", direction: "INBOUND", occurredAt: AT, subject: "Hi", from: "a@b.c" },
      { type: "EMAIL", direction: "SIDEWAYS", occurredAt: AT, subject: "Hi", from: "a", to: "b" },
      { type: "EMAIL", direction: "INBOUND", occurredAt: AT, subject: "a\nb", from: "a", to: "b" },
      { type: "STATUS_CHANGE", body: "x" },
      { type: "NOTE", body: "x", extra: true },
      { type: "NOTE", body: "x", personId: "not-a-uuid" },
    ]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("CRM-4 timeline filter and cursor", () => {
  it("reads comma-separated types in a fixed order, refusing unknown ones", () => {
    expect(parseTypes(undefined)).toEqual([]);
    expect(parseTypes(" ")).toEqual([]);
    expect(parseTypes("email,call, note,CALL")).toEqual(["CALL", "EMAIL", "NOTE"]);
    expect(() => parseTypes("call,lunch")).toThrow();
    expect(CRM_TIMELINE_TYPES).toHaveLength(10);
  });

  it("round-trips a cursor and refuses a forged one", () => {
    const raw = encodeCursor(new Date(AT), `lead:${ID}`);
    expect(decodeCursor(raw)).toEqual({ at: new Date(AT), source: "lead", id: ID });
    const forge = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
    for (const bad of [
      "%%%",
      Buffer.from("not json").toString("base64url"),
      forge({ t: AT }),
      forge({ t: "never", k: `crm:${ID}` }),
      // CRM-6 made `mail:` a source; an unknown one is still refused.
      forge({ t: AT, k: `chat:${ID}` }),
      forge({ t: AT, k: "crm:1234" }),
    ]) {
      expect(() => decodeCursor(bad), bad).toThrow();
    }
  });

  it("bounds a page and carries the filter, the people and the rights", () => {
    const res = CrmTimelineResponseSchema.safeParse({
      items: [],
      nextCursor: null,
      types: ["EMAIL"],
      canManage: false,
      people: [{ id: ID, displayName: null }],
      company: null,
    });
    expect(res.success).toBe(true);
    expect(CRM_TIMELINE_PAGE_SIZE).toBe(30);
  });
});

describe("CRM-4 document request notification e-mail", () => {
  it("says a document was requested, links the lead and names nobody", () => {
    const mail = notificationMail({
      to: ["sales@example.com"],
      siteName: "Dream Petroleum BV",
      receivedAt: new Date("2026-11-28T09:30:00Z"),
      leadUrl: "https://admin.example.com/leads/0196f0a0-0000-7000-8000-000000000001",
      kind: "document_request",
    });
    expect(mail.subject).toBe("New document request – Dream Petroleum BV");
    expect(mail.text).toContain("requested a document (PDF)");
    expect(mail.text).toContain("/leads/0196f0a0-0000-7000-8000-000000000001");
    expect(mail.text).toMatch(/does not contain the visitor's details or the document/);
  });
});
