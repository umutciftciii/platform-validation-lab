// DP-366: how a mailbox's synchronisation state is shown — the last successful sync only from a
// stored page (never a failed attempt), the last failed attempt on its own line, a temporary
// provider error says it will be tried again (no new approval), and the approve-again button says
// what the approval is for (reading, the consent itself, or sending). English and Turkish.
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { CrmMailbox } from "@dream/contracts";
import { LocaleProvider } from "../components/i18n/locale-provider";
import type { AdminLocale } from "../lib/i18n/config";
import { createTranslator } from "../lib/i18n/translate";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/crm/email",
}));

const { MailboxList, errorCodeText, reapproveLabel } =
  await import("../components/crm/email-mailboxes");

const ME = "0190f3a0-0000-7000-8000-000000009100";
const BV = "0190f3a0-0000-7000-8000-000000000001";
const SUCCESS = "2026-11-29T19:58:43.000Z"; // 20:58 Amsterdam
const FAILED = "2026-11-29T20:30:00.000Z"; // 21:30 Amsterdam
const NEXT = "2026-11-29T21:00:00.000Z"; // 22:00 Amsterdam

const box = (over: Partial<CrmMailbox> = {}): CrmMailbox => ({
  id: "0190f3a0-0000-7000-8000-000000000a01",
  siteId: BV,
  siteKey: "BV",
  provider: "GMAIL",
  address: "sales@dream.test",
  owner: { id: ME, displayName: "Me", active: true },
  mine: true,
  status: "CONNECTED",
  lastSyncAt: FAILED,
  lastSuccessAt: SUCCESS,
  lastErrorCode: null,
  lastErrorAt: null,
  failures: 0,
  nextSyncAt: NEXT,
  messagesStored: 3,
  sync: {
    current: { started: true, lastSuccessAt: SUCCESS },
    history: {
      state: "done" as const,
      windowDays: 7,
      windowChosen: true,
      from: null,
      until: null,
      processed: 0,
      total: null,
      percent: null,
      reachedAt: null,
      lastSuccessAt: SUCCESS,
    },
    quota: { waiting: false, until: null, reason: null },
  },
  connectedAt: SUCCESS,
  disconnectedAt: null,
  canDisconnect: true,
  scope: "PERSONAL" as const,
  canChangeScope: false,
  version: 1,
  sendScope: true,
  readScope: false,
  server: null,
  ...over,
});

const html = (node: ReactElement, locale: AdminLocale = "en") =>
  renderToStaticMarkup(<LocaleProvider locale={locale}>{node}</LocaleProvider>);
const text = (out: string) => out.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("DP-366 mailbox synchronisation state", () => {
  it("a temporary error: success and failure times apart, retried later, no approval asked", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box({
              status: "ERROR",
              lastErrorCode: "rate_limited",
              lastErrorAt: FAILED,
              failures: 1,
            }),
          ]}
        />,
      ),
    );
    expect(out).toContain("Error, retrying");
    // EMAIL-SETUP E3: the last good run is shown per stream (new mail, history).
    expect(out).toContain("Last successful sync of new mail: 29 Nov, 20:58");
    expect(out).toContain("Last failed attempt: 29 Nov, 21:30");
    expect(out).toContain("Next check: 29 Nov, 22:00");
    expect(out).toContain(
      "Google or Microsoft is limiting how fast the mailbox may be read (rate limit).",
    );
    expect(out).toContain("It will be tried again later; no new approval is needed.");
    expect(out).not.toContain("Approve");
    // The error line no longer carries the time in brackets.
    expect(out).not.toMatch(/retrying later\. \(/);
  });

  it("never shows a failed attempt as the last success", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box({
              status: "ERROR",
              lastSuccessAt: null,
              lastErrorCode: "provider_unavailable",
              lastErrorAt: FAILED,
              sync: {
                current: { started: false, lastSuccessAt: null },
                history: {
                  state: "none",
                  windowDays: 7,
                  windowChosen: true,
                  from: null,
                  until: null,
                  processed: 0,
                  total: null,
                  percent: null,
                  reachedAt: null,
                  lastSuccessAt: null,
                },
                quota: { waiting: false, until: null, reason: null },
              },
            }),
          ]}
        />,
      ),
    );
    expect(out).toContain("Last successful sync of new mail: Not yet");
    expect(out).toContain("Last successful history sync: Not yet");
    expect(out).toContain("Last failed attempt: 29 Nov, 21:30");
  });

  it("a missing read permission asks to approve reading; no next check is promised", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box({
              status: "REAUTH_REQUIRED",
              lastErrorCode: "permission_denied",
              lastErrorAt: FAILED,
            }),
          ]}
        />,
      ),
    );
    expect(out).toContain("Needs your approval again");
    expect(out).toContain("Approve again for reading");
    expect(out).not.toContain("Approve again for sending");
    expect(out).not.toContain("Next check");
    expect(out).not.toContain("no new approval is needed");
  });

  it("a withdrawn consent asks to approve the mailbox; read-only working mailboxes for sending", () => {
    const withdrawn = text(
      html(
        <MailboxList
          mailboxes={[
            box({ status: "REAUTH_REQUIRED", lastErrorCode: "invalid_grant", lastErrorAt: FAILED }),
          ]}
        />,
      ),
    );
    expect(withdrawn).toContain("Approve the mailbox again");
    const readOnly = text(html(<MailboxList mailboxes={[box({ sendScope: false })]} />));
    expect(readOnly).toContain("Approve again for sending");
    expect(readOnly).toContain("approved for reading only");
    // Read-only and in need of a new consent: the consent comes first, no sending hint.
    const both = text(
      html(
        <MailboxList
          mailboxes={[
            box({
              sendScope: false,
              status: "REAUTH_REQUIRED",
              lastErrorCode: "token_revoked",
              lastErrorAt: FAILED,
            }),
          ]}
        />,
      ),
    );
    expect(both).toContain("Approve the mailbox again");
    expect(both).not.toContain("approved for reading only");
  });

  it("is translated into Turkish", () => {
    const out = text(
      html(
        <MailboxList
          mailboxes={[
            box({ status: "ERROR", lastErrorCode: "provider_refused", lastErrorAt: FAILED }),
            box({
              id: "0190f3a0-0000-7000-8000-000000000a02",
              status: "REAUTH_REQUIRED",
              lastErrorCode: "permission_denied",
              lastErrorAt: FAILED,
            }),
          ]}
        />,
        "tr",
      ),
    );
    expect(out).toContain("Son başarılı güncel senkronizasyon: 29 Kas 20:58");
    expect(out).toContain("Son başarısız deneme: 29 Kas 21:30");
    expect(out).toContain("Sağlayıcı isteği reddetti; bir süre sonra tekrar denenecek.");
    expect(out).toContain("Bir süre sonra tekrar denenecek; yeniden onay gerekmez.");
    expect(out).toContain("Okuma izni için yeniden yetkilendir");
  });

  it("labels and error texts", () => {
    const en = createTranslator("en");
    expect(reapproveLabel({ status: "CONNECTED", lastErrorCode: null }, en)).toBe(
      "Approve again for sending",
    );
    expect(
      reapproveLabel({ status: "REAUTH_REQUIRED", lastErrorCode: "permission_denied" }, en),
    ).toBe("Approve again for reading");
    expect(reapproveLabel({ status: "REAUTH_REQUIRED", lastErrorCode: "token_revoked" }, en)).toBe(
      "Approve the mailbox again",
    );
    expect(errorCodeText("provider_refused", en)).toBe(
      "The provider refused the request; it will be tried again later.",
    );
    expect(errorCodeText("permission_denied", en)).toMatch(/does not allow reading/);
    expect(errorCodeText("something_new", en)).toBe("Synchronisation failed (something_new).");
  });
});
