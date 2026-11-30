/**
 * DP-391 (ADR-032 D24): the send policy's rule and the read state's rule, without a database.
 * The routes, the owner-only changes and the providers are in test/integration/leads.int.test.ts
 * (DP-391 block).
 */
import { describe, expect, it } from "vitest";
import {
  EmailSendAllowAddInputSchema,
  EmailSendModeInputSchema,
  EmailSendPolicyResponseSchema,
} from "@dream/contracts";
import { isUnread, unreadWhere } from "../../../src/crm/email/email.service.js";
import { allowedBy, refusedRecipients } from "../../../src/crm/email/send-policy.service.js";

describe("DP-391 the send policy", () => {
  const list = ["mira@allowed.example", "@team.example"];

  it("TEST allows listed addresses and whole @domains only, case-insensitively", () => {
    expect(allowedBy(list, "Mira@Allowed.Example")).toBe(true);
    expect(allowedBy(list, "anyone@team.example")).toBe(true);
    expect(allowedBy(list, "anyone@sub.team.example")).toBe(false);
    expect(allowedBy(list, "anyone@notteam.example")).toBe(false);
    expect(allowedBy(list, "mira@allowed.example.evil")).toBe(false);
    expect(allowedBy(list, "@team.example")).toBe(false);
    expect(allowedBy([], "mira@allowed.example")).toBe(false);
  });

  it("names the refused recipients in their order; an empty list in TEST refuses everyone", () => {
    expect(
      refusedRecipients("TEST", list, ["mira@allowed.example", "out@x.example", "a@team.example"]),
    ).toEqual(["out@x.example"]);
    expect(refusedRecipients("TEST", [], ["a@x.example", "b@y.example"])).toEqual([
      "a@x.example",
      "b@y.example",
    ]);
  });

  it("LIVE refuses no valid recipient, whatever the lists hold", () => {
    expect(refusedRecipients("LIVE", [], ["a@x.example"])).toEqual([]);
    expect(refusedRecipients("LIVE", list, ["out@x.example"])).toEqual([]);
  });

  it("the owner's inputs: an address or @domain (lower-cased), a mode, a version and a reason", () => {
    expect(
      EmailSendAllowAddInputSchema.parse({ entry: " Mira@Allowed.Example ", reason: "test" }),
    ).toEqual({ entry: "mira@allowed.example", reason: "test" });
    expect(
      EmailSendAllowAddInputSchema.parse({ entry: "@Team.Example", reason: "abc" }).entry,
    ).toBe("@team.example");
    for (const entry of ["no-at.example", "a@b", "two@@x.example", "a b@x.example", ""]) {
      expect(EmailSendAllowAddInputSchema.safeParse({ entry, reason: "abc" }).success).toBe(false);
    }
    expect(
      EmailSendModeInputSchema.safeParse({ mode: "LIVE", version: null, reason: "ab" }).success,
    ).toBe(false);
    expect(
      EmailSendModeInputSchema.safeParse({ mode: "OPEN", version: 1, reason: "abc" }).success,
    ).toBe(false);
    expect(
      EmailSendPolicyResponseSchema.safeParse({
        mode: "TEST",
        version: null,
        updatedAt: null,
        updatedBy: null,
        entries: [{ entry: "@x.example", source: "environment", createdAt: null, createdBy: null }],
        transport: "fake",
      }).success,
    ).toBe(true);
  });
});

describe("DP-391 the read state", () => {
  const connected = new Date("2026-11-30T12:00:00Z");
  const since = new Map([["box-a", connected]]);
  const sighting = (over: Partial<Parameters<typeof isUnread>[1][number]> = {}) => ({
    mailboxId: "box-a",
    direction: "INBOUND" as const,
    readAt: null,
    detachedAt: null,
    ...over,
  });
  const after = new Date("2026-11-30T12:00:01Z");

  it("unread: received in one's own mailbox after it was connected, not opened, not detached", () => {
    expect(isUnread(after, [sighting()], since)).toBe(true);
    expect(isUnread(connected, [sighting()], since)).toBe(true);
  });

  it("read: opened, older than the connection (history scan), sent, detached or not one's own", () => {
    expect(isUnread(after, [sighting({ readAt: after })], since)).toBe(false);
    expect(isUnread(new Date("2026-11-30T11:59:59Z"), [sighting()], since)).toBe(false);
    expect(isUnread(after, [sighting({ direction: "OUTBOUND" })], since)).toBe(false);
    expect(isUnread(after, [sighting({ detachedAt: after })], since)).toBe(false);
    expect(isUnread(after, [sighting({ mailboxId: "box-b" })], since)).toBe(false);
    expect(isUnread(after, [], since)).toBe(false);
  });

  it("the count's query asks the same per mailbox", () => {
    // DP-392: DP-391's rule for copies never told, and the known state of the others.
    expect(unreadWhere([{ id: "box-a", connectedAt: connected.toISOString() }])).toEqual([
      {
        sentAt: { gte: connected },
        mailboxes: {
          some: { mailboxId: "box-a", direction: "INBOUND", readAt: null, detachedAt: null },
        },
      },
      {
        mailboxes: {
          some: {
            mailboxId: "box-a",
            direction: "INBOUND",
            readAt: null,
            detachedAt: null,
            OR: [{ providerSeen: { not: null } }, { readSync: { not: null } }],
          },
        },
      },
    ]);
  });
});
